import { describe, expect, it } from "vitest";
import { backoffDelayMs } from "../../../src/core/backoff.js";

describe("backoffDelayMs", () => {
  const noJitter = { baseMs: 1000, capMs: 60_000, jitter: 0 };

  it("doubles per attempt from the base", () => {
    expect([1, 2, 3, 4].map((a) => backoffDelayMs(a, noJitter))).toEqual([1000, 2000, 4000, 8000]);
  });

  it("never exceeds the cap", () => {
    expect(backoffDelayMs(20, noJitter)).toBe(60_000);
    expect(backoffDelayMs(1000, noJitter)).toBe(60_000);
  });

  it("applies jitter as a fraction subtracted from the delay, using the given random source", () => {
    const opts = { baseMs: 1000, capMs: 60_000, jitter: 0.5 };
    expect(backoffDelayMs(3, { ...opts, random: () => 0 })).toBe(4000);
    expect(backoffDelayMs(3, { ...opts, random: () => 1 })).toBe(2000);
    expect(backoffDelayMs(3, { ...opts, random: () => 0.5 })).toBe(3000);
  });

  it("treats attempts below 1 as the first attempt", () => {
    expect(backoffDelayMs(0, noJitter)).toBe(1000);
  });
});
