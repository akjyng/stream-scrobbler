import { describe, expect, it } from "vitest";
import { formatClock, formatDuration, fromLocalInput, parseDuration, toLocalInput } from "../../../src/ui/lib/format.js";

describe("formatDuration / parseDuration", () => {
  it.each([[0, "0:00"], [5, "0:05"], [65.4, "1:05"], [3725, "1:02:05"]])("formats %s s as %s", (s, t) => {
    expect(formatDuration(s)).toBe(t);
  });
  it.each([["3:25", 205], ["1:02:05", 3725], ["90", 90], [" 4:00 ", 240], ["", undefined], ["1:75", undefined], ["a:bc", undefined], ["-1:00", undefined]])(
    "parses %j as %s", (t, s) => { expect(parseDuration(t)).toBe(s); });
});

describe("formatClock", () => {
  it("formats seconds into the stream as h:mm:ss", () => {
    expect(formatClock(3725)).toBe("1:02:05");
    expect(formatClock(59)).toBe("0:00:59");
  });
});

describe("local datetime input", () => {
  it("round-trips a timestamp through the datetime-local format, to the second", () => {
    const t = Date.UTC(2026, 11, 14, 20, 52, 43);
    const local = toLocalInput(t);
    expect(local).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);
    expect(fromLocalInput(local)).toBe(t);
  });
  it("rejects malformed input", () => {
    expect(fromLocalInput("yesterday")).toBeUndefined();
  });
});
