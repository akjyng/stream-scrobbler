import { describe, expect, it } from "vitest";
import { formatTwitchTime, parseTwitchDuration, streamElapsedSec, vodLink, vodTimestampSec } from "../../../src/core/stream-timing.js";

const started = Date.UTC(2026, 11, 14, 18, 0, 0);

describe("streamElapsedSec", () => {
  it("is the song's broadcast time since the stream started, after removing viewer latency", () => {
    // heard at 19:00:05, 5 s latency → broadcast at 19:00:00 → 3600 s into the stream
    expect(streamElapsedSec(started + 3_605_000, started, 5)).toBe(3600);
  });
  it("rounds down to whole seconds and never goes below 0", () => {
    expect(streamElapsedSec(started + 10_900, started, 0)).toBe(10);
    expect(streamElapsedSec(started + 2_000, started, 5)).toBe(0);
  });
});

describe("vodTimestampSec", () => {
  it("adds the global and per-entry offsets and clamps at 0", () => {
    expect(vodTimestampSec(3600, -10, 0)).toBe(3590);
    expect(vodTimestampSec(3600, -10, 25)).toBe(3615);
    expect(vodTimestampSec(5, -10, 0)).toBe(0);
  });
});

describe("formatTwitchTime", () => {
  it.each([[0, "0s"], [59, "59s"], [60, "1m0s"], [3599, "59m59s"], [3600, "1h0m0s"], [3723, "1h2m3s"], [36_000, "10h0m0s"], [12.7, "12s"]])("%s → %s", (sec, t) => {
    expect(formatTwitchTime(sec)).toBe(t);
  });
});

describe("parseTwitchDuration", () => {
  it.each([["3m21s", 201], ["1h0m5s", 3605], ["45s", 45], ["2h", 7200], ["", undefined], ["1x", undefined]])("%j → %s", (d, sec) => {
    expect(parseTwitchDuration(d)).toBe(sec);
  });
});

describe("vodLink", () => {
  it("builds the VOD URL at the timestamp", () => {
    expect(vodLink("123456789", 3723)).toBe("https://www.twitch.tv/videos/123456789?t=1h2m3s");
  });
});
