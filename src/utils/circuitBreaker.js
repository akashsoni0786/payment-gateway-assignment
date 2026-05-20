const logger = require('../utils/logger');

const CIRCUIT_STATE = {
  CLOSED: 'CLOSED',     // Normal - requests pass through
  OPEN: 'OPEN',         // Tripped - requests blocked
  HALF_OPEN: 'HALF_OPEN', // Testing - one probe request allowed
};

class CircuitBreaker {
  constructor(options = {}) {
    this.name = options.name || 'default';
    this.threshold = options.threshold || parseInt(process.env.CIRCUIT_BREAKER_THRESHOLD) || 5;
    this.timeout = options.timeout || parseInt(process.env.CIRCUIT_BREAKER_TIMEOUT_MS) || 60000;
    this.halfOpenSuccessThreshold = options.halfOpenSuccessThreshold || 2;

    this.state = CIRCUIT_STATE.CLOSED;
    this.failureCount = 0;
    this.successCount = 0;
    this.lastFailureTime = null;
    this.nextAttemptTime = null;
  }

  async execute(fn) {
    if (this.state === CIRCUIT_STATE.OPEN) {
      if (Date.now() < this.nextAttemptTime) {
        const err = new Error(`Circuit breaker [${this.name}] is OPEN. Gateway appears down.`);
        err.code = 'CIRCUIT_OPEN';
        throw err;
      }
      // Timeout elapsed — try half-open
      this._transitionTo(CIRCUIT_STATE.HALF_OPEN);
    }

    try {
      const result = await fn();
      this._onSuccess();
      return result;
    } catch (error) {
      this._onFailure(error);
      throw error;
    }
  }

  _onSuccess() {
    if (this.state === CIRCUIT_STATE.HALF_OPEN) {
      this.successCount += 1;
      if (this.successCount >= this.halfOpenSuccessThreshold) {
        this.failureCount = 0;
        this.successCount = 0;
        this._transitionTo(CIRCUIT_STATE.CLOSED);
      }
    } else {
      this.failureCount = 0;
    }
  }

  _onFailure(error) {
    this.lastFailureTime = Date.now();
    this.failureCount += 1;

    if (
      this.state === CIRCUIT_STATE.HALF_OPEN ||
      this.failureCount >= this.threshold
    ) {
      this.nextAttemptTime = Date.now() + this.timeout;
      this._transitionTo(CIRCUIT_STATE.OPEN);
    }
  }

  _transitionTo(newState) {
    if (this.state !== newState) {
      logger.warn(`CircuitBreaker [${this.name}]: ${this.state} → ${newState}`, {
        failureCount: this.failureCount,
        nextAttemptTime: this.nextAttemptTime,
      });
      this.state = newState;
    }
  }

  getStatus() {
    return {
      name: this.name,
      state: this.state,
      failureCount: this.failureCount,
      lastFailureTime: this.lastFailureTime,
      nextAttemptTime: this.nextAttemptTime,
    };
  }

  reset() {
    this.state = CIRCUIT_STATE.CLOSED;
    this.failureCount = 0;
    this.successCount = 0;
    this.lastFailureTime = null;
    this.nextAttemptTime = null;
  }
}

// Singleton per named breaker
const breakers = new Map();

const getCircuitBreaker = (name, options = {}) => {
  if (!breakers.has(name)) {
    breakers.set(name, new CircuitBreaker({ name, ...options }));
  }
  return breakers.get(name);
};

module.exports = { CircuitBreaker, getCircuitBreaker, CIRCUIT_STATE };
