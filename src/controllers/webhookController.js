const webhookService = require('../services/webhookService');
const logger = require('../utils/logger');

/**
 * POST /api/webhooks/razorpay
 * Razorpay sends async payment events here
 */
const handleRazorpayWebhook = async (req, res, next) => {
  try {
    const signature = req.headers['x-razorpay-signature'];
    if (!signature) {
      return res.status(400).json({ success: false, message: 'Missing webhook signature' });
    }

    // rawBody is set by express.raw() middleware on this route
    const rawBody = req.rawBody || JSON.stringify(req.body);

    const result = await webhookService.processWebhook(rawBody, signature, req.body);

    logger.info('Webhook processed', { result });
    return res.status(200).json({ success: true, ...result });
  } catch (error) {
    if (error.message === 'Invalid webhook signature') {
      return res.status(401).json({ success: false, message: error.message });
    }
    next(error);
  }
};

module.exports = { handleRazorpayWebhook };
