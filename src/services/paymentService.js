const { v4: uuidv4 } = require('uuid');
const { Payment, PAYMENT_STATUS } = require('../models/Payment');
const { IdempotencyKey } = require('../models/IdempotencyKey');
const gatewayService = require('./gatewayService');
const { retryWithBackoff } = require('../utils/retry');
const logger = require('../utils/logger');
const crypto = require('crypto');

/**
 * Initiate a new payment — creates Razorpay order and persists payment record
 */
const initiatePayment = async ({ idempotencyKey, amount, currency, customerId, customerEmail, description }) => {
  // ── Idempotency check ──────────────────────────────────────────────────────
  const existing = await IdempotencyKey.findOne({ key: idempotencyKey });
  if (existing) {
    logger.info('Idempotency hit: returning cached response', { idempotencyKey });
    const payment = await Payment.findById(existing.paymentId);
    return { payment, cached: true };
  }

  // ── Create Razorpay order ──────────────────────────────────────────────────
  let razorpayOrder;
  try {
    razorpayOrder = await gatewayService.createOrder({
      amount,
      currency,
      receipt: `rcpt_${Date.now()}`,
      notes: { customerId },
    });
  } catch (error) {
    logger.error('Failed to create Razorpay order', { error: error.message });
    throw error;
  }

  // ── Persist payment ────────────────────────────────────────────────────────
  const payment = new Payment({
    idempotencyKey,
    razorpayOrderId: razorpayOrder.id,
    amount,
    currency,
    customerId,
    customerEmail,
    description,
  });

  payment.addStatusHistory(PAYMENT_STATUS.PENDING, 'Payment initiated', {
    razorpayOrderId: razorpayOrder.id,
  });

  await payment.save();

  // Store idempotency record
  await IdempotencyKey.create({
    key: idempotencyKey,
    paymentId: payment._id,
  });

  logger.info('Payment initiated', {
    paymentId: payment._id,
    razorpayOrderId: razorpayOrder.id,
    amount,
    customerId,
  });

  return { payment, razorpayOrder, cached: false };
};

/**
 * Process payment after client-side Razorpay completion
 * Uses optimistic locking to prevent race conditions
 */
const processPayment = async ({ paymentId, razorpayPaymentId, razorpaySignature }) => {
  // ── Find payment with concurrency-safe lock ────────────────────────────────
  const payment = await Payment.findById(paymentId);
  if (!payment) throw new Error('Payment not found');

  if (payment.isTerminal) {
    logger.info('Payment already in terminal state, skipping', {
      paymentId,
      status: payment.status,
    });
    return payment;
  }

  if (payment.status === PAYMENT_STATUS.PROCESSING) {
    logger.warn('Payment already being processed (concurrent request?)', { paymentId });
    throw new Error('Payment is already being processed');
  }

  // ── Verify signature ───────────────────────────────────────────────────────
  const isValidSignature = gatewayService.verifyPaymentSignature({
    razorpayOrderId: payment.razorpayOrderId,
    razorpayPaymentId,
    razorpaySignature,
  });

  if (!isValidSignature) {
    logger.error('Invalid payment signature', { paymentId, razorpayPaymentId });
    await _markFailed(payment, 'Invalid payment signature', { razorpayPaymentId });
    throw new Error('Payment signature verification failed');
  }

  // ── Atomic status transition: pending → processing ─────────────────────────
  const updated = await Payment.findOneAndUpdate(
    {
      _id: paymentId,
      status: PAYMENT_STATUS.PENDING, // Only update if still pending
      version: payment.version,       // Optimistic lock
    },
    {
      $set: {
        status: PAYMENT_STATUS.PROCESSING,
        razorpayPaymentId,
        version: payment.version + 1,
      },
      $push: {
        statusHistory: {
          status: PAYMENT_STATUS.PROCESSING,
          timestamp: new Date(),
          reason: 'Processing payment with gateway',
          metadata: { razorpayPaymentId },
        },
      },
    },
    { new: true }
  );

  if (!updated) {
    throw new Error('Concurrent modification detected — please retry');
  }

  // ── Capture payment via gateway ────────────────────────────────────────────
  try {
    const captured = await gatewayService.capturePayment(
      razorpayPaymentId,
      payment.amount,
      payment.currency
    );

    await _markSuccess(updated, captured);
    logger.info('Payment processed successfully', { paymentId, razorpayPaymentId });
    return updated;
  } catch (error) {
    await _markFailed(updated, error.message, { razorpayPaymentId });
    throw error;
  }
};

/**
 * Retry a failed payment (called by queue worker or manually)
 */
const retryPayment = async (paymentId) => {
  const payment = await Payment.findById(paymentId);
  if (!payment) throw new Error('Payment not found');

  if (!payment.canRetry()) {
    throw new Error(`Payment cannot be retried: status=${payment.status}, attempts=${payment.retryCount}/${payment.maxRetries}`);
  }

  logger.info('Retrying payment', {
    paymentId,
    attempt: payment.retryCount + 1,
    maxRetries: payment.maxRetries,
  });

  // Create fresh Razorpay order for retry
  try {
    const newOrder = await retryWithBackoff(
      () => gatewayService.createOrder({
        amount: payment.amount,
        currency: payment.currency,
        receipt: `rcpt_retry_${payment.retryCount + 1}_${Date.now()}`,
        notes: { customerId: payment.customerId, retryOf: paymentId },
      }),
      {
        maxAttempts: 2,
        context: `payment-retry-${paymentId}`,
        retryOn: (err) => err.retryable !== false,
      }
    );

    await Payment.findByIdAndUpdate(paymentId, {
      $set: {
        status: PAYMENT_STATUS.PENDING,
        razorpayOrderId: newOrder.id,
        nextRetryAt: null,
      },
      $inc: { retryCount: 1 },
      $push: {
        statusHistory: {
          status: PAYMENT_STATUS.PENDING,
          timestamp: new Date(),
          reason: `Retry attempt ${payment.retryCount + 1}`,
          metadata: { newOrderId: newOrder.id },
        },
      },
    });

    return { payment: await Payment.findById(paymentId), razorpayOrder: newOrder };
  } catch (error) {
    logger.error('Retry failed permanently', { paymentId, error: error.message });
    await Payment.findByIdAndUpdate(paymentId, {
      $inc: { retryCount: 1 },
      $set: { lastError: error.message },
    });
    throw error;
  }
};

/**
 * Get payment by ID
 */
const getPayment = async (paymentId) => {
  const payment = await Payment.findById(paymentId);
  if (!payment) throw new Error('Payment not found');
  return payment;
};

/**
 * Get payment by idempotency key
 */
const getPaymentByIdempotencyKey = async (key) => {
  const record = await IdempotencyKey.findOne({ key }).populate('paymentId');
  return record?.paymentId || null;
};

/**
 * List payments for a customer
 */
const listPayments = async ({ customerId, status, page = 1, limit = 20 }) => {
  const filter = {};
  if (customerId) filter.customerId = customerId;
  if (status) filter.status = status;

  const [payments, total] = await Promise.all([
    Payment.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Payment.countDocuments(filter),
  ]);

  return { payments, total, page, limit, pages: Math.ceil(total / limit) };
};

// ─── Private helpers ──────────────────────────────────────────────────────────

const _markSuccess = async (payment, gatewayResponse) => {
  payment.status = PAYMENT_STATUS.SUCCESS;
  payment.gatewayResponse = gatewayResponse;
  payment.processedAt = new Date();
  payment.statusHistory.push({
    status: PAYMENT_STATUS.SUCCESS,
    timestamp: new Date(),
    reason: 'Payment captured successfully',
  });
  await payment.save();
};

const _markFailed = async (payment, reason, metadata) => {
  payment.status = PAYMENT_STATUS.FAILED;
  payment.failedAt = new Date();
  payment.lastError = reason;
  payment.statusHistory.push({
    status: PAYMENT_STATUS.FAILED,
    timestamp: new Date(),
    reason,
    metadata,
  });
  await payment.save();
};

module.exports = {
  initiatePayment,
  processPayment,
  retryPayment,
  getPayment,
  getPaymentByIdempotencyKey,
  listPayments,
};
