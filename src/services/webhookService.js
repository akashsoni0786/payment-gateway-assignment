const { Payment, PAYMENT_STATUS } = require('../models/Payment');
const gatewayService = require('./gatewayService');
const logger = require('../utils/logger');

// Track processed webhook event IDs to deduplicate
const processedEvents = new Set(); // In production: use Redis with TTL

/**
 * Process incoming Razorpay webhook
 * Handles: early callbacks, duplicate callbacks, conflicting states
 */
const processWebhook = async (rawBody, signature, payload) => {
  // ── Signature verification ─────────────────────────────────────────────────
  const isValid = gatewayService.verifyWebhookSignature(rawBody, signature);
  if (!isValid) {
    logger.warn('Webhook signature verification failed');
    throw new Error('Invalid webhook signature');
  }

  const { event, payload: eventPayload } = payload;
  const eventId = payload.account_id + '_' + (eventPayload?.payment?.entity?.id || '') + '_' + event;

  // ── Deduplication ──────────────────────────────────────────────────────────
  if (processedEvents.has(eventId)) {
    logger.info('Duplicate webhook received, skipping', { eventId });
    return { skipped: true, reason: 'duplicate' };
  }

  logger.info('Processing webhook', { event, eventId });

  try {
    const result = await handleWebhookEvent(event, eventPayload);
    processedEvents.add(eventId);

    // Cleanup old events (simple in-memory, use Redis TTL in production)
    if (processedEvents.size > 10000) {
      const toDelete = [...processedEvents].slice(0, 1000);
      toDelete.forEach((id) => processedEvents.delete(id));
    }

    return result;
  } catch (error) {
    logger.error('Webhook processing failed', { event, error: error.message });
    throw error;
  }
};

const handleWebhookEvent = async (event, payload) => {
  switch (event) {
    case 'payment.captured':
      return handlePaymentCaptured(payload.payment.entity);
    case 'payment.failed':
      return handlePaymentFailed(payload.payment.entity);
    case 'order.paid':
      return handleOrderPaid(payload.order.entity);
    default:
      logger.info(`Unhandled webhook event: ${event}`);
      return { handled: false, event };
  }
};

const handlePaymentCaptured = async (paymentEntity) => {
  const payment = await Payment.findOne({ razorpayOrderId: paymentEntity.order_id });
  if (!payment) {
    logger.warn('Webhook: payment not found for order', { orderId: paymentEntity.order_id });
    return { handled: false, reason: 'payment_not_found' };
  }

  // ── Conflict resolution: webhook vs in-flight processing ──────────────────
  if (payment.status === PAYMENT_STATUS.SUCCESS) {
    logger.info('Webhook: payment already marked success', { paymentId: payment._id });
    return { handled: true, skipped: true };
  }

  if (payment.status === PAYMENT_STATUS.FAILED) {
    // Conflicting state: gateway says captured, we have it as failed
    // Gateway is source of truth — update to success
    logger.warn('Conflicting state: webhook says captured but payment is failed. Correcting.', {
      paymentId: payment._id,
    });
  }

  // Only update if not already in terminal success state
  await Payment.findByIdAndUpdate(payment._id, {
    $set: {
      status: PAYMENT_STATUS.SUCCESS,
      razorpayPaymentId: paymentEntity.id,
      processedAt: new Date(),
      webhookReceived: true,
      webhookPayload: paymentEntity,
      gatewayResponse: paymentEntity,
    },
    $push: {
      statusHistory: {
        status: PAYMENT_STATUS.SUCCESS,
        timestamp: new Date(),
        reason: 'Confirmed via webhook: payment.captured',
        metadata: { razorpayPaymentId: paymentEntity.id },
      },
    },
  });

  logger.info('Payment confirmed via webhook', {
    paymentId: payment._id,
    razorpayPaymentId: paymentEntity.id,
  });

  return { handled: true, paymentId: payment._id };
};

const handlePaymentFailed = async (paymentEntity) => {
  const payment = await Payment.findOne({ razorpayOrderId: paymentEntity.order_id });
  if (!payment) return { handled: false, reason: 'payment_not_found' };

  // Don't overwrite a success with failure (race condition guard)
  if (payment.status === PAYMENT_STATUS.SUCCESS) {
    logger.warn('Conflicting webhook: payment.failed received but payment already succeeded', {
      paymentId: payment._id,
    });
    return { handled: true, skipped: true, reason: 'already_successful' };
  }

  if (payment.status === PAYMENT_STATUS.FAILED) {
    return { handled: true, skipped: true };
  }

  await Payment.findByIdAndUpdate(payment._id, {
    $set: {
      status: PAYMENT_STATUS.FAILED,
      failedAt: new Date(),
      webhookReceived: true,
      webhookPayload: paymentEntity,
      lastError: paymentEntity.error_description || 'Payment failed',
    },
    $push: {
      statusHistory: {
        status: PAYMENT_STATUS.FAILED,
        timestamp: new Date(),
        reason: 'Confirmed via webhook: payment.failed',
        metadata: {
          errorCode: paymentEntity.error_code,
          errorDescription: paymentEntity.error_description,
        },
      },
    },
  });

  logger.info('Payment failed confirmed via webhook', { paymentId: payment._id });
  return { handled: true, paymentId: payment._id };
};

const handleOrderPaid = async (orderEntity) => {
  const payment = await Payment.findOne({ razorpayOrderId: orderEntity.id });
  if (!payment) return { handled: false };

  logger.info('Order paid webhook received', { orderId: orderEntity.id, paymentId: payment._id });
  return { handled: true };
};

module.exports = { processWebhook };
