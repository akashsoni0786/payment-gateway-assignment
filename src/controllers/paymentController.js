const paymentService = require('../services/paymentService');
const { scheduleRetry } = require('../queues/retryQueue');
const { PAYMENT_STATUS } = require('../models/Payment');
const logger = require('../utils/logger');

/**
 * POST /api/payments
 * Initiate a new payment
 */
const initiatePayment = async (req, res, next) => {
  try {
    const { amount, currency, customerId, customerEmail, description } = req.body;
    const idempotencyKey = req.idempotencyKey;

    const { payment, razorpayOrder, cached } = await paymentService.initiatePayment({
      idempotencyKey,
      amount,
      currency,
      customerId,
      customerEmail,
      description,
    });

    const statusCode = cached ? 200 : 201;
    return res.status(statusCode).json({
      success: true,
      cached,
      data: {
        paymentId: payment._id,
        status: payment.status,
        amount: payment.amount,
        currency: payment.currency,
        razorpayOrderId: payment.razorpayOrderId,
        razorpayKeyId: process.env.RAZORPAY_KEY_ID || 'rzp_test_demo',
        // Client uses these to open Razorpay checkout
        checkoutOptions: razorpayOrder
          ? {
              key: process.env.RAZORPAY_KEY_ID || 'rzp_test_demo',
              amount: payment.amount,
              currency: payment.currency,
              order_id: razorpayOrder.id,
              name: 'Payment Gateway',
              description: payment.description || 'Payment',
            }
          : undefined,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/payments/:id/process
 * Confirm payment after Razorpay checkout completion
 */
const processPayment = async (req, res, next) => {
  try {
    const { id: paymentId } = req.params;
    const { razorpayPaymentId, razorpaySignature } = req.body;

    const payment = await paymentService.processPayment({
      paymentId,
      razorpayPaymentId,
      razorpaySignature,
    });

    return res.status(200).json({
      success: true,
      data: {
        paymentId: payment._id,
        status: payment.status,
        processedAt: payment.processedAt,
      },
    });
  } catch (error) {
    // Auto-schedule retry for retryable errors
    if (error.retryable && req.params.id) {
      const payment = await paymentService.getPayment(req.params.id).catch(() => null);
      if (payment?.canRetry()) {
        await scheduleRetry(req.params.id, payment.retryCount).catch((e) =>
          logger.error('Failed to schedule retry', { error: e.message })
        );
      }
    }
    next(error);
  }
};

/**
 * GET /api/payments/:id
 * Get payment status
 */
const getPayment = async (req, res, next) => {
  try {
    const payment = await paymentService.getPayment(req.params.id);
    return res.status(200).json({
      success: true,
      data: {
        paymentId: payment._id,
        status: payment.status,
        amount: payment.amount,
        currency: payment.currency,
        customerId: payment.customerId,
        retryCount: payment.retryCount,
        createdAt: payment.createdAt,
        processedAt: payment.processedAt,
        failedAt: payment.failedAt,
        lastError: payment.lastError,
        statusHistory: payment.statusHistory,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/payments
 * List payments
 */
const listPayments = async (req, res, next) => {
  try {
    const result = await paymentService.listPayments(req.query);
    return res.status(200).json({ success: true, ...result });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/payments/:id/retry
 * Manually trigger a retry
 */
const retryPayment = async (req, res, next) => {
  try {
    const { id: paymentId } = req.params;
    const payment = await paymentService.getPayment(paymentId);

    if (!payment.canRetry()) {
      return res.status(400).json({
        success: false,
        message: `Payment cannot be retried: status=${payment.status}, attempts=${payment.retryCount}/${payment.maxRetries}`,
      });
    }

    const scheduled = await scheduleRetry(paymentId, payment.retryCount);
    return res.status(202).json({
      success: true,
      message: 'Retry scheduled',
      data: { paymentId, ...scheduled },
    });
  } catch (error) {
    next(error);
  }
};

module.exports = { initiatePayment, processPayment, getPayment, listPayments, retryPayment };
