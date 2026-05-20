require('./setup');
const { Payment, PAYMENT_STATUS } = require('../models/Payment');
const { IdempotencyKey } = require('../models/IdempotencyKey');
const paymentService = require('../services/paymentService');
const gatewayService = require('../services/gatewayService');

// Mock gateway calls so tests are deterministic
jest.mock('../services/gatewayService');

const mockOrder = {
  id: 'order_test_123',
  amount: 10000,
  currency: 'INR',
  status: 'created',
};

const mockCapture = {
  id: 'pay_test_abc',
  status: 'captured',
  amount: 10000,
};

beforeEach(() => {
  gatewayService.createOrder.mockResolvedValue(mockOrder);
  gatewayService.capturePayment.mockResolvedValue(mockCapture);
  gatewayService.verifyPaymentSignature.mockReturnValue(true);
});

afterEach(() => jest.clearAllMocks());

describe('Payment Service', () => {
  // ── Initiation ───────────────────────────────────────────────────────────
  describe('initiatePayment', () => {
    const basePayload = {
      idempotencyKey: 'test-key-001',
      amount: 10000,
      currency: 'INR',
      customerId: 'cust_123',
      customerEmail: 'test@example.com',
    };

    it('should create a payment in PENDING state', async () => {
      const { payment, cached } = await paymentService.initiatePayment(basePayload);
      expect(cached).toBe(false);
      expect(payment.status).toBe(PAYMENT_STATUS.PENDING);
      expect(payment.amount).toBe(10000);
      expect(payment.razorpayOrderId).toBe('order_test_123');
    });

    it('should return cached response on duplicate idempotency key', async () => {
      await paymentService.initiatePayment(basePayload);
      const { cached } = await paymentService.initiatePayment(basePayload);
      expect(cached).toBe(true);
      expect(gatewayService.createOrder).toHaveBeenCalledTimes(1); // not called again
    });

    it('should store idempotency record', async () => {
      await paymentService.initiatePayment(basePayload);
      const record = await IdempotencyKey.findOne({ key: basePayload.idempotencyKey });
      expect(record).not.toBeNull();
    });

    it('should add status history entry', async () => {
      const { payment } = await paymentService.initiatePayment(basePayload);
      expect(payment.statusHistory).toHaveLength(1);
      expect(payment.statusHistory[0].status).toBe(PAYMENT_STATUS.PENDING);
    });

    it('should fail gracefully when gateway is down', async () => {
      gatewayService.createOrder.mockRejectedValueOnce(new Error('Gateway down'));
      await expect(paymentService.initiatePayment({ ...basePayload, idempotencyKey: 'key-gw-fail' }))
        .rejects.toThrow('Gateway down');
    });
  });

  // ── Processing ───────────────────────────────────────────────────────────
  describe('processPayment', () => {
    let paymentId;

    beforeEach(async () => {
      const { payment } = await paymentService.initiatePayment({
        idempotencyKey: `key-${Date.now()}`,
        amount: 10000,
        currency: 'INR',
        customerId: 'cust_456',
      });
      paymentId = payment._id.toString();
    });

    it('should transition pending → processing → success', async () => {
      const result = await paymentService.processPayment({
        paymentId,
        razorpayPaymentId: 'pay_abc123',
        razorpaySignature: 'valid_sig',
      });
      expect(result.status).toBe(PAYMENT_STATUS.SUCCESS);
    });

    it('should reject invalid signature', async () => {
      gatewayService.verifyPaymentSignature.mockReturnValueOnce(false);
      await expect(
        paymentService.processPayment({
          paymentId,
          razorpayPaymentId: 'pay_abc123',
          razorpaySignature: 'bad_sig',
        })
      ).rejects.toThrow('signature verification failed');

      const payment = await Payment.findById(paymentId);
      expect(payment.status).toBe(PAYMENT_STATUS.FAILED);
    });

    it('should prevent double processing (concurrent requests)', async () => {
      // First call succeeds
      await paymentService.processPayment({
        paymentId,
        razorpayPaymentId: 'pay_abc123',
        razorpaySignature: 'valid_sig',
      });

      // Second call on same terminal payment should not re-process
      const result = await paymentService.processPayment({
        paymentId,
        razorpayPaymentId: 'pay_abc123',
        razorpaySignature: 'valid_sig',
      });
      expect(result.status).toBe(PAYMENT_STATUS.SUCCESS);
      expect(gatewayService.capturePayment).toHaveBeenCalledTimes(1); // only once
    });

    it('should mark failed when gateway capture fails', async () => {
      gatewayService.capturePayment.mockRejectedValueOnce(new Error('Gateway capture failed'));
      await expect(
        paymentService.processPayment({
          paymentId,
          razorpayPaymentId: 'pay_abc123',
          razorpaySignature: 'valid_sig',
        })
      ).rejects.toThrow();

      const payment = await Payment.findById(paymentId);
      expect(payment.status).toBe(PAYMENT_STATUS.FAILED);
    });
  });

  // ── Retry logic ──────────────────────────────────────────────────────────
  describe('retryPayment', () => {
    it('should allow retry on a failed payment within max attempts', async () => {
      const { payment: p } = await paymentService.initiatePayment({
        idempotencyKey: `retry-key-${Date.now()}`,
        amount: 5000,
        currency: 'INR',
        customerId: 'cust_789',
      });

      // Force to failed state
      await Payment.findByIdAndUpdate(p._id, { status: PAYMENT_STATUS.FAILED });

      gatewayService.createOrder.mockResolvedValueOnce({ ...mockOrder, id: 'order_retry_1' });
      const { payment } = await paymentService.retryPayment(p._id.toString());

      expect(payment.retryCount).toBe(1);
      expect(payment.status).toBe(PAYMENT_STATUS.PENDING);
    });

    it('should reject retry on successful payment', async () => {
      const { payment: p } = await paymentService.initiatePayment({
        idempotencyKey: `retry-success-${Date.now()}`,
        amount: 5000,
        currency: 'INR',
        customerId: 'cust_789',
      });
      await Payment.findByIdAndUpdate(p._id, { status: PAYMENT_STATUS.SUCCESS });

      await expect(paymentService.retryPayment(p._id.toString()))
        .rejects.toThrow('cannot be retried');
    });

    it('should reject retry when max attempts exceeded', async () => {
      const { payment: p } = await paymentService.initiatePayment({
        idempotencyKey: `retry-max-${Date.now()}`,
        amount: 5000,
        currency: 'INR',
        customerId: 'cust_789',
      });
      await Payment.findByIdAndUpdate(p._id, {
        status: PAYMENT_STATUS.FAILED,
        retryCount: 3,
        maxRetries: 3,
      });

      await expect(paymentService.retryPayment(p._id.toString()))
        .rejects.toThrow('cannot be retried');
    });
  });

  // ── Listing ──────────────────────────────────────────────────────────────
  describe('listPayments', () => {
    it('should return paginated results filtered by customerId', async () => {
      await paymentService.initiatePayment({
        idempotencyKey: `list-1-${Date.now()}`,
        amount: 1000, currency: 'INR', customerId: 'cust_list',
      });
      await paymentService.initiatePayment({
        idempotencyKey: `list-2-${Date.now()}`,
        amount: 2000, currency: 'INR', customerId: 'cust_list',
      });

      const result = await paymentService.listPayments({ customerId: 'cust_list', page: 1, limit: 10 });
      expect(result.payments).toHaveLength(2);
      expect(result.total).toBe(2);
    });
  });
});
