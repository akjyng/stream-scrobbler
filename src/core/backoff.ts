/**
 * Exponential back-off delay for retry attempt `attempt` (1-based): base × 2^(attempt−1),
 * capped at `capMs`, then reduced by up to `jitter` × delay using `random` (default Math.random).
 * Pure apart from the random source, which tests inject.
 */
export interface BackoffOptions {
  readonly baseMs: number;
  readonly capMs: number;
  /** Fraction 0..1 of the delay that may be randomly subtracted, to spread retries. */
  readonly jitter: number;
  readonly random?: () => number;
}

export function backoffDelayMs(attempt: number, options: BackoffOptions): number {
  const exponent = Math.max(0, Math.floor(attempt) - 1);
  // Cap the exponent before exponentiating so huge attempt counts can't overflow to Infinity.
  const raw = options.baseMs * 2 ** Math.min(exponent, 52);
  const delay = Math.min(options.capMs, raw);
  const random = options.random ?? Math.random;
  return Math.round(delay * (1 - options.jitter * random()));
}
