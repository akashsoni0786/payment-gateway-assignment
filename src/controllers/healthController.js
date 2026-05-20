const mongoose = require('mongoose');
const { gatewayBreaker } = require('../services/gatewayService');
const { getQueueMetrics } = require('../queues/retryQueue');

const healthCheck = async (req, res) => {
  const dbStatus = mongoose.connection.readyState === 1 ? 'connected' : 'disconnected';
  const queueMetrics = await getQueueMetrics();

  const status = {
    status: dbStatus === 'connected' ? 'healthy' : 'degraded',
    timestamp: new Date().toISOString(),
    services: {
      database: { status: dbStatus },
      circuitBreaker: gatewayBreaker.getStatus(),
      retryQueue: queueMetrics,
    },
    uptime: process.uptime(),
    memory: process.memoryUsage(),
  };

  const httpStatus = status.status === 'healthy' ? 200 : 503;
  return res.status(httpStatus).json(status);
};

module.exports = { healthCheck };
