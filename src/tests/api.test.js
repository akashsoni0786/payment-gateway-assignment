require('./setup');
const request = require('supertest');
const { app } = require('../app');
const gatewayService = require('../services/gatewayService');

jest.mock('../services/gatewayService');
jest.mock('../queues/retryQueue', () => ({
  scheduleRetry: jest.fn().mockResolvedValue({ jobId: 'mock-job', delay: 1000 }),
  getQueueMetrics: jest.fn().mockResolvedValue({ waiting: 0, active: 0 }),
}));

const mockOrder = { id: 'order_api_test', amount: 10000, currency: 'INR', status: 'created' };

beforeEach(() => {
  gatewayService.createOrder.mockResolvedValue(mockOrder);
  gatewayService.capturePayment.mockResolvedValue({ id: 'pay_api', status: 'captured' });
  gatewayService.verifyPaymentSignature.mockReturnValue(true);
  gatewayService.verifyWebhookSignature.mockReturnValue(true);
  gatewayService.gatewayBreaker = { getStatus: () => ({ state: 'CLOSED', failureCount: 0 }) };
});

afterEach(() => jest.clearAllMocks());

describe('Payment API', () => {
  // ── Initiation ─────────────────────────────────────────────────────────
  describe('POST /api/payments', () => {
    it('should return 400 without Idempotency-Key header', async () => {
      const res = await request(app)
        .post('/api/payments')
        .send({ amount: 10000, customerId: 'cust_1' });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/Idempotency-Key/);
    });

    it('should return 400 for amount below minimum', async () => {
      const res = await request(app)
        .post('/api/payments')
        .set('Idempotency-Key', 'test-key-001')
        .send({ amount: 50, customerId: 'cust_1' });
      expect(res.status).toBe(400);
    });

    it('should create payment and return 201', async () => {
      const res = await request(app)
        .post('/api/payments')
        .set('Idempotency-Key', 'test-key-002')
        .send({ amount: 10000, customerId: 'cust_1', currency: 'INR' });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.status).toBe('pending');
      expect(res.body.data.paymentId).toBeDefined();
    });

    it('should return 200 (cached) on repeated idempotency key', async () => {
      await request(app)
        .post('/api/payments')
        .set('Idempotency-Key', 'idem-key-003')
        .send({ amount: 10000, customerId: 'cust_2' });

      const res = await request(app)
        .post('/api/payments')
        .set('Idempotency-Key', 'idem-key-003')
        .send({ amount: 10000, customerId: 'cust_2' });

      expect(res.status).toBe(200);
      expect(res.body.cached).toBe(true);
    });
  });

  // ── Get payment ─────────────────────────────────────────────────────────
  describe('GET /api/payments/:id', () => {
    it('should return 404 for non-existent payment', async () => {
      const res = await request(app).get('/api/payments/000000000000000000000000');
      expect(res.status).toBe(404);
    });

    it('should return payment details', async () => {
      const createRes = await request(app)
        .post('/api/payments')
        .set('Idempotency-Key', 'get-test-key')
        .send({ amount: 5000, customerId: 'cust_get' });

      const { paymentId } = createRes.body.data;
      const res = await request(app).get(`/api/payments/${paymentId}`);
      expect(res.status).toBe(200);
      expect(res.body.data.amount).toBe(5000);
      expect(res.body.data.statusHistory).toBeDefined();
    });
  });

  // ── Process payment ──────────────────────────────────────────────────────
  describe('POST /api/payments/:id/process', () => {
    it('should process payment to success', async () => {
      const createRes = await request(app)
        .post('/api/payments')
        .set('Idempotency-Key', 'process-test-key')
        .send({ amount: 10000, customerId: 'cust_proc' });

      const { paymentId } = createRes.body.data;
      const res = await request(app)
        .post(`/api/payments/${paymentId}/process`)
        .send({ razorpayPaymentId: 'pay_xyz', razorpaySignature: 'sig_valid' });

      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('success');
    });
  });

  // ── Retry ────────────────────────────────────────────────────────────────
  describe('POST /api/payments/:id/retry', () => {
    it('should schedule retry for failed payment', async () => {
      const { Payment } = require('../models/Payment');
      const createRes = await request(app)
        .post('/api/payments')
        .set('Idempotency-Key', 'retry-api-key')
        .send({ amount: 10000, customerId: 'cust_retry' });

      const { paymentId } = createRes.body.data;
      await Payment.findByIdAndUpdate(paymentId, { status: 'failed' });

      const res = await request(app).post(`/api/payments/${paymentId}/retry`);
      expect(res.status).toBe(202);
      expect(res.body.message).toBe('Retry scheduled');
    });
  });

  // ── Health ───────────────────────────────────────────────────────────────
  describe('GET /health', () => {
    it('should return health status', async () => {
      const res = await request(app).get('/health');
      expect(res.status).toBe(200);
      expect(res.body.services).toBeDefined();
    });
  });
});

// ── Webhook tests ──────────────────────────────────────────────────────────────
describe('Webhook API', () => {
  it('should reject webhook with missing signature', async () => {
    const res = await request(app)
      .post('/api/webhooks/razorpay')
      .send({ event: 'payment.captured' });
    expect(res.status).toBe(400);
  });

  it('should reject webhook with invalid signature', async () => {
    gatewayService.verifyWebhookSignature.mockReturnValueOnce(false);
    const res = await request(app)
      .post('/api/webhooks/razorpay')
      .set('x-razorpay-signature', 'invalid_sig')
      .send({ event: 'payment.captured', payload: {} });
    expect(res.status).toBe(401);
  });

  it('should process valid payment.captured webhook', async () => {
    // Create a payment first
    const createRes = await request(app)
      .post('/api/payments')
      .set('Idempotency-Key', 'webhook-test-key')
      .send({ amount: 10000, customerId: 'cust_wh' });

    const { razorpayOrderId } = createRes.body.data;

    const res = await request(app)
      .post('/api/webhooks/razorpay')
      .set('x-razorpay-signature', 'valid_sig')
      .send({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: 'pay_webhook_001',
              order_id: razorpayOrderId || 'order_api_test',
              status: 'captured',
            },
          },
        },
      });

    expect(res.status).toBe(200);
  });
});
