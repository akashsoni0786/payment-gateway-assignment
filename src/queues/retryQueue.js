const Bull = require('bull');
const { getRedisClient } = require('../config/redis');
const paymentService = require('../services/paymentService');
const { Payment, PAYMENT_STATUS } = require('../models/Payment');
const { calculateBackoffDelay } = require('../utils/retry');
const logger = require('../utils/logger');

let retryQueue = null;

const getRetryQueue = () => {
  if (!retryQueue) {
    retryQueue = new Bull('payment-retry', {
      redis: {
        host: process.env.REDIS_HOST || 'localhost',
        port: parseInt(process.env.REDIS_PORT) || 6379,
      },
      defaultJobOptions: {
        attempts: parseInt(process.env.MAX_RETRY_ATTEMPTS) || 3,
        backoff: {
          type: 'exponential',
          delay: parseInt(process.env.RETRY_BASE_DELAY_MS) || 1000,
        },
        removeOnComplete: 100,
        removeOnFail: 200,
      },
    });

    retryQueue.process(async (job) => {
      const { paymentId } = job.data;
      logger.info('Processing retry job', { paymentId, attempt: job.attemptsMade + 1 });

      const payment = await Payment.findById(paymentId);
      if (!payment) {
        logger.warn('Retry job: payment not found', { paymentId });
        return;
      }

      if (payment.isTerminal) {
        logger.info('Retry job: payment already terminal, skipping', { paymentId });
        return;
      }

      return paymentService.retryPayment(paymentId);
    });

    retryQueue.on('completed', (job) => {
      logger.info('Retry job completed', { jobId: job.id, paymentId: job.data.paymentId });
    });

    retryQueue.on('failed', (job, err) => {
      logger.error('Retry job failed', {
        jobId: job.id,
        paymentId: job.data.paymentId,
        attempt: job.attemptsMade,
        error: err.message,
      });
    });

    retryQueue.on('stalled', (job) => {
      logger.warn('Retry job stalled', { jobId: job.id });
    });
  }

  return retryQueue;
};

/**
 * Schedule a payment for retry with exponential backoff delay
 */
const scheduleRetry = async (paymentId, attemptNumber = 0) => {
  const delay = calculateBackoffDelay(
    attemptNumber,
    parseInt(process.env.RETRY_BASE_DELAY_MS) || 1000,
    parseInt(process.env.RETRY_MAX_DELAY_MS) || 30000
  );

  const nextRetryAt = new Date(Date.now() + delay);

  // Update payment with next retry time
  await Payment.findByIdAndUpdate(paymentId, {
    $set: { nextRetryAt },
  });

  try {
    const queue = getRetryQueue();
    const job = await queue.add({ paymentId }, { delay: Math.round(delay) });

    logger.info('Retry scheduled', {
      paymentId,
      jobId: job.id,
      delay: Math.round(delay),
      nextRetryAt,
    });

    return { jobId: job.id, nextRetryAt, delay };
  } catch (error) {
    // If Redis is unavailable, fall back to in-process retry
    logger.warn('Queue unavailable, falling back to direct retry', { paymentId, error: error.message });
    return scheduleDirectRetry(paymentId, delay);
  }
};

/**
 * Fallback: retry without queue (when Redis is down)
 */
const scheduleDirectRetry = async (paymentId, delay) => {
  setTimeout(async () => {
    try {
      await paymentService.retryPayment(paymentId);
    } catch (err) {
      logger.error('Direct retry failed', { paymentId, error: err.message });
    }
  }, delay);

  return { jobId: null, nextRetryAt: new Date(Date.now() + delay), delay };
};

/**
 * Get queue metrics for monitoring
 */
const getQueueMetrics = async () => {
  try {
    const queue = getRetryQueue();
    const [waiting, active, completed, failed, delayed] = await Promise.all([
      queue.getWaitingCount(),
      queue.getActiveCount(),
      queue.getCompletedCount(),
      queue.getFailedCount(),
      queue.getDelayedCount(),
    ]);
    return { waiting, active, completed, failed, delayed };
  } catch (error) {
    return { error: 'Queue unavailable' };
  }
};

module.exports = { getRetryQueue, scheduleRetry, getQueueMetrics };
