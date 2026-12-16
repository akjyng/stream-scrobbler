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

export interface LimitNotice {
  readonly window: "hourly" | "daily";
  readonly used: number;
  readonly max: number;
  /** When the next call is allowed, if none is left. */
  readonly until: number | null;
}

/** Share of a limit that is worth a warning. */
const NEARLY = 0.8;

/** The limit that is used up, or nearly. One that is used up comes first, then the later to free up. */
export function limitNotice(log: CallLog, limits: RateLimits, now: number): LimitNotice | undefined {
  const notices: LimitNotice[] = [];
  for (const { window, max, span } of [
    { window: "daily", max: limits.maxPerDay, span: DAY_MS },
    { window: "hourly", max: limits.maxPerHour, span: HOUR_MS },
  ] as const) {
    if (max === undefined) continue;
    const inWindow = log.filter((t) => t > now - span);
    if (inWindow.length < max * NEARLY) continue;
    // With a lowered limit more than one call has to age out.
    const freeing = inWindow[inWindow.length - max];
    notices.push({ window, used: inWindow.length, max, until: freeing === undefined ? null : freeing + span });
  }
  return notices.sort((a, b) => (b.until ?? 0) - (a.until ?? 0))[0];
}

/** Record a call at `now`, dropping entries older than a day. */
export function recordCall(log: CallLog, now: number): CallLog {
  return [...log.filter((t) => t > now - DAY_MS), now];
}
