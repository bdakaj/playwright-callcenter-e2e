/** Short routing timeouts so ring and queue expiry can be tested in seconds, not minutes. */
export const TEST_TIMINGS = {
  ringTimeoutMs: 4_000,
  queueTimeoutMs: 8_000,
} as const;
