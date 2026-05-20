const mongoose = require('mongoose');

// Stores idempotency keys with cached responses
// TTL: 24 hours (standard practice)
const idempotencySchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    requestHash: { type: String }, // MD5 of request body to detect mismatches
    responseStatus: { type: Number },
    responseBody: { type: mongoose.Schema.Types.Mixed },
    paymentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Payment' },
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 24 * 60 * 60 * 1000), // 24h TTL
      index: { expireAfterSeconds: 0 },
    },
  },
  { timestamps: true }
);

const IdempotencyKey = mongoose.model('IdempotencyKey', idempotencySchema);

module.exports = { IdempotencyKey };
