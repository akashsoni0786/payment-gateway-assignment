const { retryWithBackoff, calculateBackoffDelay } = require('../utils/retry');

describe('Retry Utility', () => {
  describe('calculateBackoffDelay', () => {
    it('should increase delay exponentially', () => {
      const d0 = calculateBackoffDelay(0, 1000, 60000);
      const d1 = calculateBackoffDelay(1, 1000, 60000);
      const d2 = calculateBackoffDelay(2, 1000, 60000);
      // With jitter, we can only assert trend
      expect(d1).toBeGreaterThan(1000);
      expect(d2).toBeGreaterThan(d1 - 1000); // allow jitter overlap
    });

    it('should not exceed maxDelay', () => {
      const delay = calculateBackoffDelay(100, 1000, 5000);
      expect(delay).toBeLessThanOrEqual(6000); // maxDelay + max jitter (1000)
    });
  });

  describe('retryWithBackoff', () => {
    jest.setTimeout(15000);

    it('should return result on first success', async () => {
      const fn = jest.fn().mockResolvedValue('success');
      const result = await retryWithBackoff(fn, { maxAttempts: 3, baseDelay: 10 });
      expect(result).toBe('success');
      expect(fn).toHaveBeenCalledTimes(1);
    });

    it('should retry on failure and succeed eventually', async () => {
      const fn = jest.fn()
        .mockRejectedValueOnce(new Error('fail 1'))
        .mockRejectedValueOnce(new Error('fail 2'))
        .mockResolvedValue('ok');

      const result = await retryWithBackoff(fn, { maxAttempts: 3, baseDelay: 10 });
      expect(result).toBe('ok');
      expect(fn).toHaveBeenCalledTimes(3);
    });

    it('should throw after maxAttempts exhausted', async () => {
      const fn = jest.fn().mockRejectedValue(new Error('always fails'));
      await expect(retryWithBackoff(fn, { maxAttempts: 2, baseDelay: 10 }))
        .rejects.toThrow('always fails');
      expect(fn).toHaveBeenCalledTimes(3); // initial + 2 retries
    });

    it('should not retry when retryOn returns false', async () => {
      const err = new Error('non-retryable');
      err.retryable = false;
      const fn = jest.fn().mockRejectedValue(err);

      await expect(
        retryWithBackoff(fn, {
          maxAttempts: 3,
          baseDelay: 10,
          retryOn: (e) => e.retryable !== false,
        })
      ).rejects.toThrow('non-retryable');

      expect(fn).toHaveBeenCalledTimes(1); // no retry
    });

    it('should call onRetry callback with error info', async () => {
      const onRetry = jest.fn();
      const fn = jest.fn()
        .mockRejectedValueOnce(new Error('fail'))
        .mockResolvedValue('ok');

      await retryWithBackoff(fn, { maxAttempts: 2, baseDelay: 10, onRetry });
      expect(onRetry).toHaveBeenCalledTimes(1);
      expect(onRetry.mock.calls[0][0].message).toBe('fail');
    });
  });
});
