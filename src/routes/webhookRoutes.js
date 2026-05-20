const express = require('express');
const router = express.Router();
const { handleRazorpayWebhook } = require('../controllers/webhookController');
const { webhookLimiter } = require('../middlewares/rateLimiter');

// Raw body capture for Razorpay signature verification
router.use((req, res, next) => {
  let rawData = '';
  req.on('data', (chunk) => { rawData += chunk; });
  req.on('end', () => { req.rawBody = rawData; next(); });
});

/**
 * @swagger
 * /api/webhooks/razorpay:
 *   post:
 *     summary: Razorpay webhook endpoint
 *     tags: [Webhooks]
 *     description: Receives async payment status updates from Razorpay
 *     parameters:
 *       - in: header
 *         name: x-razorpay-signature
 *         required: true
 *         schema:
 *           type: string
 */
router.post('/razorpay', webhookLimiter, handleRazorpayWebhook);

module.exports = router;
