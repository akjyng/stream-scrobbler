import { describe, expect, it } from "vitest";
import { checkLimits, effectiveLimits, recordCall, type CallLog } from "../../../src/app/providers/limits.js";

const H = 3_600_000;
const D = 24 * H;
const t0 = 1_700_000_000_000;

function log(...times: number[]): CallLog {
  return times.reduce<CallLog>((l, t) => recordCall(l, t), []);
}

describe("effectiveLimits", () => {
  it("lowers the daily cap to the user's cap when that is stricter", () => {
    expect(effectiveLimits({ minIntervalSec: 15, maxPerDay: 1000, billing: "per-request" }, 150).maxPerDay).toBe(150);
    expect(effectiveLimits({ minIntervalSec: 15, maxPerDay: 100, billing: "per-request" }, 150).maxPerDay).toBe(100);
  });

  it("treats a user cap of 0 or none as no extra cap", () => {
    expect(effectiveLimits({ minIntervalSec: 15, billing: "free" }, 0).maxPerDay).toBeUndefined();
    expect(effectiveLimits({ minIntervalSec: 15, billing: "free" }, undefined).maxPerDay).toBeUndefined();
  });
});

describe("checkLimits", () => {
  const limits = { minIntervalSec: 15, maxPerHour: 3, maxPerDay: 5 };

  it("allows the first call", () => {
    expect(checkLimits([], limits, t0)).toEqual({ allowed: true });
  });

  it("refuses a call sooner than the minimum interval, saying when the next is allowed", () => {
    expect(checkLimits(log(t0), limits, t0 + 10_000)).toEqual({ allowed: false, reason: "interval", retryAt: t0 + 15_000 });
    expect(checkLimits(log(t0), limits, t0 + 15_000)).toEqual({ allowed: true });
  });

  it("enforces a rolling hourly cap", () => {
    const l = log(t0, t0 + 60_000, t0 + 120_000);
    expect(checkLimits(l, limits, t0 + 30 * 60_000)).toEqual({ allowed: false, reason: "hourly", retryAt: t0 + H });
    expect(checkLimits(l, limits, t0 + H)).toEqual({ allowed: true });
  });

  it("enforces a rolling daily cap", () => {
    const l = log(t0, t0 + 2 * H, t0 + 4 * H, t0 + 6 * H, t0 + 8 * H);
    expect(checkLimits(l, limits, t0 + 10 * H)).toEqual({ allowed: false, reason: "daily", retryAt: t0 + D });
  });

  it("recordCall drops entries older than a day", () => {
    expect(recordCall(log(t0, t0 + 1000), t0 + D + 500)).toEqual([t0 + 1000, t0 + D + 500]);
  });
});
