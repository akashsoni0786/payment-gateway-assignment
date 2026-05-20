const logger = require('../utils/logger');

// Centralized error handler
const errorHandler = (err, req, res, next) => {
  logger.error('Unhandled error', {
    message: err.message,
    stack: err.stack,
    path: req.path,
    method: req.method,
    code: err.code,
  });

  // Circuit breaker open
  if (err.code === 'CIRCUIT_OPEN') {
    return res.status(503).json({
      success: false,
      message: 'Payment gateway is temporarily unavailable. Please try again later.',
      code: 'GATEWAY_UNAVAILABLE',
    });
  }

  // Gateway timeout
  if (err.code === 'GATEWAY_TIMEOUT') {
    return res.status(504).json({
      success: false,
      message: 'Payment gateway timed out. Your payment may still be processing.',
      code: 'GATEWAY_TIMEOUT',
    });
  }

  // Duplicate / concurrent processing
  if (err.message?.includes('concurrent') || err.message?.includes('already being processed')) {
    return res.status(409).json({
      success: false,
      message: err.message,
      code: 'CONCURRENT_REQUEST',
    });
  }

  // Not found
  if (err.message === 'Payment not found') {
    return res.status(404).json({
      success: false,
      message: 'Payment not found',
      code: 'NOT_FOUND',
    });
  }

  // Mongoose validation error
  if (err.name === 'ValidationError') {
    const errors = Object.values(err.errors).map((e) => ({
      field: e.path,
      message: e.message,
    }));
    return res.status(400).json({ success: false, message: 'Validation failed', errors });
  }

  // Mongoose duplicate key
  if (err.code === 11000) {
    return res.status(409).json({
      success: false,
      message: 'Duplicate request detected',
      code: 'DUPLICATE',
    });
  }

  // Default 500
  return res.status(500).json({
    success: false,
    message: process.env.NODE_ENV === 'production' ? 'Internal server error' : err.message,
    code: 'INTERNAL_ERROR',
  });
};

// 404 handler
const notFoundHandler = (req, res) => {
  res.status(404).json({
    success: false,
    message: `Route ${req.method} ${req.path} not found`,
  });
};

// Request logging middleware
const requestLogger = (req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    logger.info('HTTP Request', {
      method: req.method,
      path: req.path,
      status: res.statusCode,
      duration: `${Date.now() - start}ms`,
      ip: req.ip,
    });
  });
  next();
};

module.exports = { errorHandler, notFoundHandler, requestLogger };
