const Razorpay = require('razorpay');
const crypto = require('crypto');
const logger = require('../utils/logger');
const { getCircuitBreaker } = require('../utils/circuitBreaker');

// Initialize Razorpay client
const getRazorpayInstance = () => {
  return new Razorpay({
    key_id: process.env.RAZORPAY_KEY_ID || 'rzp_test_demo',
    key_secret: process.env.RAZORPAY_KEY_SECRET || 'demo_secret',
  });
};

const gatewayBreaker = getCircuitBreaker('razorpay-gateway', {
  threshold: 5,
  timeout: 60000,
});

/**
 * Create a Razorpay order (first step before payment)
 */
const createOrder = async ({ amount, currency = 'INR', receipt, notes = {} }) => {
  return gatewayBreaker.execute(async () => {
    try {
      // In test/dev: use simulation if no valid keys
      if (!process.env.RAZORPAY_KEY_ID || process.env.RAZORPAY_KEY_ID === 'your_razorpay_key_id') {
        return simulateCreateOrder({ amount, currency, receipt });
      }

      const razorpay = getRazorpayInstance();
      const order = await razorpay.orders.create({
        amount,
        currency,
        receipt,
        notes,
        payment_capture: 1,
      });

      logger.info('Razorpay order created', { orderId: order.id, amount, currency });
      return order;
    } catch (error) {
      logger.error('Razorpay createOrder failed', { error: error.message });
      throw mapGatewayError(error);
    }
  });
};

/**
 * Fetch payment details from Razorpay
 */
const fetchPayment = async (razorpayPaymentId) => {
  return gatewayBreaker.execute(async () => {
    try {
      if (!process.env.RAZORPAY_KEY_ID || process.env.RAZORPAY_KEY_ID === 'your_razorpay_key_id') {
        return simulateFetchPayment(razorpayPaymentId);
      }

      const razorpay = getRazorpayInstance();
      const payment = await razorpay.payments.fetch(razorpayPaymentId);
      return payment;
    } catch (error) {
      logger.error('Razorpay fetchPayment failed', { error: error.message, razorpayPaymentId });
      throw mapGatewayError(error);
    }
  });
};

/**
 * Capture a previously authorized payment
 */
const capturePayment = async (razorpayPaymentId, amount, currency = 'INR') => {
  return gatewayBreaker.execute(async () => {
    try {
      if (!process.env.RAZORPAY_KEY_ID || process.env.RAZORPAY_KEY_ID === 'your_razorpay_key_id') {
        return simulateCapturePayment(razorpayPaymentId, amount);
      }

      const razorpay = getRazorpayInstance();
      const payment = await razorpay.payments.capture(razorpayPaymentId, amount, currency);
      return payment;
    } catch (error) {
      logger.error('Razorpay capturePayment failed', { error: error.message });
      throw mapGatewayError(error);
    }
  });
};

/**
 * Verify Razorpay webhook signature
 */
const verifyWebhookSignature = (rawBody, signature) => {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET || 'webhook_secret_demo';
  const expectedSignature = crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest('hex');
  return expectedSignature === signature;
};

/**
 * Verify payment signature (from client after payment)
 */
const verifyPaymentSignature = ({ razorpayOrderId, razorpayPaymentId, razorpaySignature }) => {
  const secret = process.env.RAZORPAY_KEY_SECRET || 'demo_secret';
  const body = `${razorpayOrderId}|${razorpayPaymentId}`;
  const expectedSignature = crypto
    .createHmac('sha256', secret)
    .update(body)
    .digest('hex');
  return expectedSignature === razorpaySignature;
};

// ─── Simulation helpers for dev/test ─────────────────────────────────────────

const simulateCreateOrder = ({ amount, currency, receipt }) => {
  // 5% chance of gateway error to simulate real-world
  if (Math.random() < 0.05) {
    const err = new Error('Gateway temporarily unavailable');
    err.code = 'GATEWAY_ERROR';
    throw err;
  }

  return {
    id: `order_sim_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
    entity: 'order',
    amount,
    amount_paid: 0,
    amount_due: amount,
    currency,
    receipt,
    status: 'created',
    created_at: Math.floor(Date.now() / 1000),
  };
};

const simulateFetchPayment = (paymentId) => {
  const rand = Math.random();

  // Simulate random outcomes
  if (rand < 0.05) {
    const err = new Error('Gateway timeout');
    err.code = 'GATEWAY_TIMEOUT';
    throw err;
  }

  const status = rand < 0.85 ? 'captured' : 'failed';
  return {
    id: paymentId,
    entity: 'payment',
    status,
    error_code: status === 'failed' ? 'BAD_REQUEST_ERROR' : null,
    error_description: status === 'failed' ? 'Payment failed by bank' : null,
  };
};

const simulateCapturePayment = (paymentId, amount) => {
  // Simulate 10% random failure + 5% timeout
  const rand = Math.random();
  if (rand < 0.05) {
    const err = new Error('Gateway timeout');
    err.code = 'GATEWAY_TIMEOUT';
    throw err;
  }
  if (rand < 0.15) {
    const err = new Error('Payment capture failed');
    err.code = 'PAYMENT_FAILED';
    throw err;
  }

  return {
    id: paymentId,
    entity: 'payment',
    amount,
    status: 'captured',
    captured_at: Math.floor(Date.now() / 1000),
  };
};

// ─── Error mapping ────────────────────────────────────────────────────────────

const mapGatewayError = (error) => {
  const mapped = new Error(error.message || 'Gateway error');
  mapped.originalError = error;

  if (error.code === 'ECONNABORTED' || error.message?.includes('timeout')) {
    mapped.code = 'GATEWAY_TIMEOUT';
    mapped.retryable = true;
  } else if (error.statusCode >= 500) {
    mapped.code = 'GATEWAY_SERVER_ERROR';
    mapped.retryable = true;
  } else if (error.statusCode === 429) {
    mapped.code = 'GATEWAY_RATE_LIMITED';
    mapped.retryable = true;
  } else {
    mapped.code = 'GATEWAY_ERROR';
    mapped.retryable = false;
  }

  return mapped;
};

module.exports = {
  createOrder,
  fetchPayment,
  capturePayment,
  verifyWebhookSignature,
  verifyPaymentSignature,
  gatewayBreaker,
};
