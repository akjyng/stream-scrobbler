import { describe, expect, it } from "vitest";
import { nextPauseState, type PauseState } from "../../../src/app/providers/pause.js";

const now = Date.UTC(2026, 11, 14, 18, 0, 0);
const fresh: PauseState = { consecutiveFailures: 0 };
const opts = { random: () => 0 };

describe("nextPauseState", () => {
  it("success and no-match clear failures and any pause", () => {
    const failing: PauseState = { consecutiveFailures: 3, pausedUntil: now + 1000, reason: "unavailable", message: "x" };
    expect(nextPauseState(failing, { kind: "no-match" }, now, opts)).toEqual(fresh);
    expect(nextPauseState(failing, { kind: "match", track: { artist: "a", title: "t" } }, now, opts)).toEqual(fresh);
  });

  it("rate-limited honours retryAfterSec", () => {
    const s = nextPauseState(fresh, { kind: "error", reason: "rate-limited", message: "slow", retryAfterSec: 90 }, now, opts);
    expect(s).toMatchObject({ pausedUntil: now + 90_000, reason: "rate-limited", message: "slow" });
  });

  it("rate-limited without retryAfter backs off, growing with consecutive failures up to 10 minutes", () => {
    const err = { kind: "error", reason: "rate-limited", message: "slow" } as const;
    let s = fresh;
    const waits: number[] = [];
    for (let i = 0; i < 8; i++) {
      s = nextPauseState(s, err, now, opts);
      waits.push((s.pausedUntil ?? now) - now);
    }
    expect(waits.slice(0, 4)).toEqual([15_000, 30_000, 60_000, 120_000]);
    expect(Math.max(...waits)).toBe(600_000);
  });

  it("quota pauses until the next UTC midnight", () => {
    const s = nextPauseState(fresh, { kind: "error", reason: "quota", message: "out" }, now, opts);
    expect(s.pausedUntil).toBe(Date.UTC(2026, 11, 15));
    expect(s.reason).toBe("quota");
  });

  it("auth pauses with no end time, until settings change", () => {
    const s = nextPauseState(fresh, { kind: "error", reason: "auth", message: "bad key" }, now, opts);
    expect(s).toMatchObject({ reason: "auth", pausedUntil: Number.POSITIVE_INFINITY });
  });

  it("unavailable backs off like rate limiting", () => {
    const s = nextPauseState({ consecutiveFailures: 1 }, { kind: "error", reason: "unavailable", message: "down" }, now, opts);
    expect(s).toMatchObject({ consecutiveFailures: 2, pausedUntil: now + 30_000, reason: "unavailable" });
  });

  it("transient and bad-input do not pause", () => {
    for (const reason of ["transient", "bad-input"] as const) {
      const s = nextPauseState(fresh, { kind: "error", reason, message: "m" }, now, opts);
      expect(s.pausedUntil).toBeUndefined();
    }
  });
});
