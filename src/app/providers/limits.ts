import type { ProviderLimits } from "@stream-scrobbler/provider-api";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** Timestamps (UTC ms, ascending) of calls made in the last 24 hours. */
export type CallLog = readonly number[];

export interface RateLimits {
  readonly minIntervalSec: number;
  readonly maxPerHour?: number;
  readonly maxPerDay?: number;
}

export type LimitDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: "interval" | "hourly" | "daily"; readonly retryAt: number };

/** The provider's limits, with the daily cap lowered to the user's cap if that is stricter (0 = none). */
export function effectiveLimits(limits: ProviderLimits, userDailyCap: number | undefined): RateLimits {
  const caps = [limits.maxPerDay, userDailyCap && userDailyCap > 0 ? userDailyCap : undefined].filter(
    (v): v is number => v !== undefined,
  );
  return {
    minIntervalSec: limits.minIntervalSec,
    ...(limits.maxPerHour !== undefined && { maxPerHour: limits.maxPerHour }),
    ...(caps.length > 0 && { maxPerDay: Math.min(...caps) }),
  };
}

/** Whether a call may be made at `now`. Windows are rolling (last hour, last 24 hours). */
export function checkLimits(log: CallLog, limits: RateLimits, now: number): LimitDecision {
  const last = log.at(-1);
  if (last !== undefined && now - last < limits.minIntervalSec * 1000) {
    return { allowed: false, reason: "interval", retryAt: last + limits.minIntervalSec * 1000 };
  }
  const windows = [
    { reason: "hourly", max: limits.maxPerHour, span: HOUR_MS },
    { reason: "daily", max: limits.maxPerDay, span: DAY_MS },
  ] as const;
  for (const { reason, max, span } of windows) {
    if (max === undefined) continue;
    const inWindow = log.filter((t) => t > now - span);
    const oldest = inWindow[0];
    if (inWindow.length >= max && oldest !== undefined) {
      return { allowed: false, reason, retryAt: oldest + span };
    }
  }
  return { allowed: true };
}

/** Record a call at `now`, dropping entries older than a day. */
export function recordCall(log: CallLog, now: number): CallLog {
  return [...log.filter((t) => t > now - DAY_MS), now];
}
