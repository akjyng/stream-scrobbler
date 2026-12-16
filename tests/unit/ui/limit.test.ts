import { describe, expect, it } from "vitest";
import { limitText } from "../../../src/ui/lib/limit.js";

const time = (ms: number) => `T${String(ms)}`;

describe("limitText", () => {
  it("says how many requests are left, and how to allow more", () => {
    expect(limitText("audd", { window: "daily", used: 85, max: 100, until: null, yours: true }, time)).toBe(
      "Nearly at the limit: audd has used 85 of 100 requests in the last 24 hours. Recognition stops after 15 more. To use more, raise the daily request cap under Settings, if your plan covers it.",
    );
  });
  it("says when it continues, and doesn't offer to raise the provider's own limit", () => {
    expect(limitText("audd", { window: "daily", used: 100, max: 100, until: 5, yours: false }, time)).toBe(
      "Not recognising songs: audd has used all 100 requests allowed in 24 hours. Requests free up again from T5.",
    );
    expect(limitText("x", { window: "hourly", used: 9, max: 9, until: 5, yours: false }, time)).toContain("all 9 requests allowed in an hour.");
  });
});
