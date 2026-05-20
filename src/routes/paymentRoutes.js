const express = require('express');
const router = express.Router();
const paymentController = require('../controllers/paymentController');
const { validate, schemas, requireIdempotencyKey } = require('../middlewares/validation');
const { paymentInitLimiter } = require('../middlewares/rateLimiter');

/**
 * @swagger
 * /api/payments:
 *   post:
 *     summary: Initiate a new payment
 *     tags: [Payments]
 *     parameters:
 *       - in: header
 *         name: Idempotency-Key
 *         required: true
 *         schema:
 *           type: string
 *         description: Unique key to prevent duplicate payments (use UUID)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [amount, customerId]
 *             properties:
 *               amount:
 *                 type: integer
 *                 description: Amount in paise (e.g. 10000 = ₹100)
 *                 example: 10000
 *               currency:
 *                 type: string
 *                 default: INR
 *               customerId:
 *                 type: string
 *                 example: cust_123
 *               customerEmail:
 *                 type: string
 *               description:
 *                 type: string
 *     responses:
 *       201:
 *         description: Payment initiated
 *       400:
 *         description: Validation error
 *       429:
 *         description: Rate limit exceeded
 */
router.post(
  '/',
  paymentInitLimiter,
  requireIdempotencyKey,
  validate(schemas.initiatePayment),
  paymentController.initiatePayment
);

/**
 * @swagger
 * /api/payments/{id}:
 *   get:
 *     summary: Get payment status
 *     tags: [Payments]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Payment details
 *       404:
 *         description: Payment not found
 */
router.get('/', validate(schemas.listPayments, 'query'), paymentController.listPayments);
router.get('/:id', paymentController.getPayment);

/**
 * @swagger
 * /api/payments/{id}/process:
 *   post:
 *     summary: Confirm payment after Razorpay checkout
 *     tags: [Payments]
 */
router.post('/:id/process', paymentController.processPayment);

/**
 * @swagger
 * /api/payments/{id}/retry:
 *   post:
 *     summary: Manually schedule a payment retry
 *     tags: [Payments]
 */
router.post('/:id/retry', paymentController.retryPayment);

module.exports = router;
