const { CircuitBreaker, CIRCUIT_STATE } = require('../utils/circuitBreaker');

describe('Circuit Breaker', () => {
  let breaker;

  beforeEach(() => {
    breaker = new CircuitBreaker({ name: 'test', threshold: 3, timeout: 500 });
  });

  it('should start in CLOSED state', () => {
    expect(breaker.state).toBe(CIRCUIT_STATE.CLOSED);
  });

  it('should allow requests when CLOSED', async () => {
    const result = await breaker.execute(() => Promise.resolve('ok'));
    expect(result).toBe('ok');
  });

  it('should open after threshold failures', async () => {
    const failFn = () => Promise.reject(new Error('fail'));
    for (let i = 0; i < 3; i++) {
      await breaker.execute(failFn).catch(() => {});
    }
    expect(breaker.state).toBe(CIRCUIT_STATE.OPEN);
  });

  it('should throw CIRCUIT_OPEN error when OPEN', async () => {
    // Trip the breaker
    const failFn = () => Promise.reject(new Error('fail'));
    for (let i = 0; i < 3; i++) {
      await breaker.execute(failFn).catch(() => {});
    }

    const error = await breaker.execute(() => Promise.resolve('ok')).catch((e) => e);
    expect(error.code).toBe('CIRCUIT_OPEN');
  });

  it('should transition to HALF_OPEN after timeout', async () => {
    const failFn = () => Promise.reject(new Error('fail'));
    for (let i = 0; i < 3; i++) {
      await breaker.execute(failFn).catch(() => {});
    }
    expect(breaker.state).toBe(CIRCUIT_STATE.OPEN);

    // Fast-forward timeout
    breaker.nextAttemptTime = Date.now() - 1;

    await breaker.execute(() => Promise.resolve('ok')).catch(() => {});
    // After one success in HALF_OPEN, successCount = 1 (need 2 to close)
    expect([CIRCUIT_STATE.HALF_OPEN, CIRCUIT_STATE.CLOSED]).toContain(breaker.state);
  });

  it('should close after enough successes in HALF_OPEN', async () => {
    const failFn = () => Promise.reject(new Error('fail'));
    for (let i = 0; i < 3; i++) {
      await breaker.execute(failFn).catch(() => {});
    }
    breaker.nextAttemptTime = Date.now() - 1;

    // Two successes to close (halfOpenSuccessThreshold = 2)
    await breaker.execute(() => Promise.resolve('ok'));
    await breaker.execute(() => Promise.resolve('ok'));
    expect(breaker.state).toBe(CIRCUIT_STATE.CLOSED);
  });

  it('should reset correctly', () => {
    breaker.failureCount = 5;
    breaker.state = CIRCUIT_STATE.OPEN;
    breaker.reset();
    expect(breaker.state).toBe(CIRCUIT_STATE.CLOSED);
    expect(breaker.failureCount).toBe(0);
  });
});
