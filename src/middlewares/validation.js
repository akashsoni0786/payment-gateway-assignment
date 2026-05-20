const Joi = require('joi');

const validate = (schema, property = 'body') => {
  return (req, res, next) => {
    const { error, value } = schema.validate(req[property], { abortEarly: false, stripUnknown: true });
    if (error) {
      const errors = error.details.map((d) => ({
        field: d.path.join('.'),
        message: d.message,
      }));
      return res.status(400).json({ success: false, message: 'Validation failed', errors });
    }
    req[property] = value;
    next();
  };
};

const schemas = {
  initiatePayment: Joi.object({
    amount: Joi.number().integer().min(100).required()
      .messages({ 'number.min': 'Amount must be at least 100 paise (₹1)' }),
    currency: Joi.string().uppercase().length(3).default('INR'),
    customerId: Joi.string().trim().min(1).max(100).required(),
    customerEmail: Joi.string().email().optional(),
    description: Joi.string().max(500).optional(),
  }),

  processPayment: Joi.object({
    razorpayPaymentId: Joi.string().required(),
    razorpaySignature: Joi.string().required(),
  }),

  listPayments: Joi.object({
    customerId: Joi.string().optional(),
    status: Joi.string()
      .valid('pending', 'processing', 'success', 'failed', 'refunded')
      .optional(),
    page: Joi.number().integer().min(1).default(1),
    limit: Joi.number().integer().min(1).max(100).default(20),
  }),
};

// Idempotency key header validation
const requireIdempotencyKey = (req, res, next) => {
  const key = req.headers['idempotency-key'];
  if (!key || key.trim().length === 0) {
    return res.status(400).json({
      success: false,
      message: 'Idempotency-Key header is required',
    });
  }
  if (key.length > 255) {
    return res.status(400).json({
      success: false,
      message: 'Idempotency-Key must be 255 characters or fewer',
    });
  }
  req.idempotencyKey = key.trim();
  next();
};

module.exports = { validate, schemas, requireIdempotencyKey };
