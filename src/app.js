require('dotenv').config();
const express = require('express');
const swaggerUi = require('swagger-ui-express');
const YAML = require('yamljs');
const path = require('path');

const connectDB = require('./config/database');
const paymentRoutes = require('./routes/paymentRoutes');
const webhookRoutes = require('./routes/webhookRoutes');
const { healthCheck } = require('./controllers/healthController');
const { globalLimiter } = require('./middlewares/rateLimiter');
const { errorHandler, notFoundHandler, requestLogger } = require('./middlewares/errorHandler');
const logger = require('./utils/logger');

const app = express();

// ── Middleware ─────────────────────────────────────────────────────────────────
app.use(requestLogger);
app.use(globalLimiter);
app.use(express.json({ limit: '10kb' }));
app.use(express.urlencoded({ extended: true }));

// Security headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  next();
});

// ── Swagger docs ───────────────────────────────────────────────────────────────
try {
  const swaggerDoc = YAML.load(path.join(__dirname, 'config/swagger.yaml'));
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(swaggerDoc, {
    customSiteTitle: 'Payment Gateway API',
  }));
} catch (e) {
  logger.warn('Swagger docs not loaded:', e.message);
}

// ── Routes ─────────────────────────────────────────────────────────────────────
app.get('/health', healthCheck);
app.use('/api/payments', paymentRoutes);
app.use('/api/webhooks', webhookRoutes);

// ── Error Handling ─────────────────────────────────────────────────────────────
app.use(notFoundHandler);
app.use(errorHandler);

// ── Server start ───────────────────────────────────────────────────────────────
const startServer = async () => {
  try {
    await connectDB();
    const PORT = process.env.PORT || 3000;
    const server = app.listen(PORT, () => {
      logger.info(`Payment Gateway running on port ${PORT}`);
      logger.info(`API Docs: http://localhost:${PORT}/api/docs`);
      logger.info(`Health: http://localhost:${PORT}/health`);
    });

    // Graceful shutdown
    const shutdown = async (signal) => {
      logger.info(`${signal} received. Starting graceful shutdown...`);
      server.close(async () => {
        const mongoose = require('mongoose');
        await mongoose.disconnect();
        logger.info('Server shutdown complete');
        process.exit(0);
      });
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));

    return server;
  } catch (error) {
    logger.error('Failed to start server', { error: error.message });
    process.exit(1);
  }
};

if (require.main === module) {
  startServer();
}

module.exports = { app, startServer };
