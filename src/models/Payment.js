const mongoose = require('mongoose');

const PAYMENT_STATUS = {
  PENDING: 'pending',
  PROCESSING: 'processing',
  SUCCESS: 'success',
  FAILED: 'failed',
  REFUNDED: 'refunded',
};

const paymentSchema = new mongoose.Schema(
  {
    // Idempotency key — unique per client request
    idempotencyKey: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },

    // Razorpay order/payment IDs
    razorpayOrderId: { type: String, index: true },
    razorpayPaymentId: { type: String, index: true },

    amount: {
      type: Number,
      required: true,
      min: 100, // minimum 1 rupee (paise)
    },
    currency: { type: String, default: 'INR', uppercase: true },

    status: {
      type: String,
      enum: Object.values(PAYMENT_STATUS),
      default: PAYMENT_STATUS.PENDING,
      index: true,
    },

    // Who is paying
    customerId: { type: String, required: true, index: true },
    customerEmail: { type: String },
    description: { type: String },

    // Retry tracking
    retryCount: { type: Number, default: 0 },
    maxRetries: { type: Number, default: parseInt(process.env.MAX_RETRY_ATTEMPTS) || 3 },
    nextRetryAt: { type: Date },
    lastError: { type: String },

    // Webhook / callback
    webhookReceived: { type: Boolean, default: false },
    webhookPayload: { type: mongoose.Schema.Types.Mixed },

    // State machine history for full traceability
    statusHistory: [
      {
        status: String,
        timestamp: { type: Date, default: Date.now },
        reason: String,
        metadata: mongoose.Schema.Types.Mixed,
      },
    ],

    // Concurrency control: optimistic locking
    version: { type: Number, default: 0 },

    // Metadata from gateway
    gatewayResponse: { type: mongoose.Schema.Types.Mixed },

    processedAt: { type: Date },
    failedAt: { type: Date },
  },
  {
    timestamps: true,
    optimisticConcurrency: true,
  }
);

// Version bump on every save for optimistic locking
paymentSchema.pre('save', function (next) {
  if (this.isModified() && !this.isNew) {
    this.version += 1;
  }
  next();
});

// Helper: add an entry to status history
paymentSchema.methods.addStatusHistory = function (status, reason, metadata) {
  this.statusHistory.push({ status, reason, metadata });
  this.status = status;
};

// Helper: check if payment can be retried
paymentSchema.methods.canRetry = function () {
  return (
    this.status === PAYMENT_STATUS.FAILED &&
    this.retryCount < this.maxRetries
  );
};

// Virtual: is payment terminal (no more transitions)
paymentSchema.virtual('isTerminal').get(function () {
  return [PAYMENT_STATUS.SUCCESS, PAYMENT_STATUS.REFUNDED].includes(this.status);
});

const Payment = mongoose.model('Payment', paymentSchema);

module.exports = { Payment, PAYMENT_STATUS };
