const logger = require('./logger');

/**
 * Calculate exponential backoff delay with jitter
 * Formula: min(baseDelay * 2^attempt + jitter, maxDelay)
 */
const calculateBackoffDelay = (attempt, baseDelay = 1000, maxDelay = 30000) => {
  const exponential = baseDelay * Math.pow(2, attempt);
  const jitter = Math.random() * 1000; // up to 1s jitter to avoid thundering herd
  return Math.min(exponential + jitter, maxDelay);
};

/**
 * Retry a function with exponential backoff
 * @param {Function} fn - async function to retry
 * @param {Object} options
 */
const retryWithBackoff = async (fn, options = {}) => {
  const {
    maxAttempts = parseInt(process.env.MAX_RETRY_ATTEMPTS) || 3,
    baseDelay = parseInt(process.env.RETRY_BASE_DELAY_MS) || 1000,
    maxDelay = parseInt(process.env.RETRY_MAX_DELAY_MS) || 30000,
    retryOn = () => true, // predicate: should we retry this error?
    onRetry = () => {},
    context = 'operation',
  } = options;

  let lastError;

  for (let attempt = 0; attempt <= maxAttempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (error) {
      lastError = error;

      const isLastAttempt = attempt === maxAttempts;
      const shouldRetry = retryOn(error) && !isLastAttempt;

      logger.warn(`Retry [${context}] attempt ${attempt + 1}/${maxAttempts + 1} failed`, {
        error: error.message,
        willRetry: shouldRetry,
      });

      if (!shouldRetry) break;

      const delay = calculateBackoffDelay(attempt, baseDelay, maxDelay);
      logger.info(`Retry [${context}] waiting ${Math.round(delay)}ms before attempt ${attempt + 2}`);

      await onRetry(error, attempt, delay);
      await sleep(delay);
    }
  }

  throw lastError;
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

module.exports = { retryWithBackoff, calculateBackoffDelay, sleep };
