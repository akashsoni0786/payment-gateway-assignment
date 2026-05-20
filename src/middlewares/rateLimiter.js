const rateLimit = require('express-rate-limit');
const logger = require('../utils/logger');

// Global API rate limit
const globalLimiter = rateLimit({
  windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000, // 15 min
  max: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS) || 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many requests, please try again later.',
  },
  handler: (req, res, next, options) => {
    logger.warn('Rate limit exceeded', { ip: req.ip, path: req.path });
    res.status(429).json(options.message);
  },
});

// Stricter limit for payment initiation (prevent abuse)
const paymentInitLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 10,
  keyGenerator: (req) => req.headers['x-customer-id'] || req.ip,
  message: {
    success: false,
    message: 'Too many payment requests. Please wait before trying again.',
  },
  handler: (req, res, next, options) => {
    logger.warn('Payment initiation rate limit exceeded', {
      customerId: req.headers['x-customer-id'],
      ip: req.ip,
    });
    res.status(429).json(options.message);
  },
});

// Webhook rate limit
const webhookLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 200,
  message: { success: false, message: 'Webhook rate limit exceeded' },
});

module.exports = { globalLimiter, paymentInitLimiter, webhookLimiter };
