import type { RecognitionErrorReason, RecognitionResult } from "@stream-scrobbler/provider-api";
import { backoffDelayMs } from "../../core/backoff.js";

/** Whether recognition is paused for the active provider, and why. */
export interface PauseState {
  readonly consecutiveFailures: number;
  /** UTC ms until which calls are paused; `Infinity` = until the user changes settings. */
  readonly pausedUntil?: number;
  readonly reason?: RecognitionErrorReason;
  readonly message?: string;
}

const PAUSE_BACKOFF = { baseMs: 15_000, capMs: 600_000, jitter: 0.2 };

function nextUtcMidnight(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

/**
 * How a recognition result changes the pause state (SPEC §7):
 * success/no-match reset; rate-limited honours Retry-After, else growing back-off;
 * quota pauses until the next UTC day; auth pauses until settings change; unavailable backs
 * off; transient and bad-input don't pause.
 */
export function nextPauseState(
  state: PauseState,
  result: RecognitionResult,
  now: number,
  options: { readonly random?: () => number } = {},
): PauseState {
  if (result.kind !== "error") return { consecutiveFailures: 0 };
  const { reason, message } = result;
  if (reason === "transient" || reason === "bad-input") {
    return { consecutiveFailures: state.consecutiveFailures };
  }
  const failures = state.consecutiveFailures + 1;
  const backoff = () => now + backoffDelayMs(failures, { ...PAUSE_BACKOFF, ...options });
  let pausedUntil: number;
  switch (reason) {
    case "rate-limited":
      pausedUntil = result.retryAfterSec !== undefined ? now + result.retryAfterSec * 1000 : backoff();
      break;
    case "quota":
      pausedUntil = nextUtcMidnight(now);
      break;
    case "auth":
      pausedUntil = Number.POSITIVE_INFINITY;
      break;
    case "unavailable":
      pausedUntil = backoff();
      break;
  }
  return { consecutiveFailures: failures, pausedUntil, reason, message };
}
