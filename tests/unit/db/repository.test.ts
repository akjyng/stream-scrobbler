import { describe, expect, it } from "vitest";
import { SCHEMA_VERSION, openDatabase } from "../../../src/app/db/database.js";
import { Repository } from "../../../src/app/db/repository.js";
import type { Play } from "../../../src/core/plays.js";

const T0 = Date.UTC(2026, 11, 14, 20, 0, 0);

function play(overrides: Partial<Play> = {}): Play {
  return {
    id: "play-1", songKey: "t:a|s", providerId: "fake",
    track: { artist: "Artist", title: "Song", album: "Album", durationSec: 200 },
    observationIds: ["o1", "o2"], impliedStarts: [T0, T0 + 1000], estimatedStart: T0 + 500, startApproximate: false,
    detectedAt: T0 + 40_000, heardFrom: T0 + 40_000, heardUntil: T0 + 80_000, lastMatchAt: T0 + 70_000,
    confirmed: true, closed: false, ignoreDuration: false,
    ...overrides,
  };
}

function repo(): Repository {
  return new Repository(openDatabase(":memory:"));
}

describe("openDatabase", () => {
  it("applies migrations up to the current schema version, and is idempotent", () => {
    const db = openDatabase(":memory:");
    const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    expect(version).toBe(SCHEMA_VERSION);
    expect(() => new Repository(db)).not.toThrow();
  });
});

describe("Repository: key/value, settings and provider settings", () => {
  it("stores key/value strings", () => {
    const r = repo();
    expect(r.getKv("pairing_token")).toBeUndefined();
    r.setKv("pairing_token", "abc");
    r.setKv("pairing_token", "def");
    expect(r.getKv("pairing_token")).toBe("def");
  });

  it("stores JSON settings", () => {
    const r = repo();
    r.setSetting("app", { captureIntervalSec: 45 });
    expect(r.getSetting("app")).toEqual({ captureIntervalSec: 45 });
  });

  it("implements the provider settings store", () => {
    const r = repo();
    expect(r.providerSettings.get("audd")).toEqual({});
    r.providerSettings.set("audd", { apiToken: "t", cap: 3 });
    expect(r.providerSettings.get("audd")).toEqual({ apiToken: "t", cap: 3 });
  });
});

describe("Repository: provider usage", () => {
  it("records calls and reloads the last day's log and the total", () => {
    const r = repo();
    r.usageStore.record("p", T0 - 25 * 3_600_000);
    r.usageStore.record("p", T0 - 1000);
    r.usageStore.record("p", T0);
    r.usageStore.record("other", T0);
    expect(r.usageStore.load("p", T0)).toEqual({ log: [T0 - 1000, T0], total: 3 });
  });
});

describe("Repository: observations and plays", () => {
  it("stores observations of every outcome", () => {
    const r = repo();
    r.insertObservation({ id: "o1", providerId: "fake", channel: "chan", capturedAt: T0, clipLengthSec: 10,
      result: { kind: "match", track: { artist: "A", title: "T", songOffsetSec: 12 } }, playId: "play-1" });
    r.insertObservation({ id: "o2", providerId: "fake", channel: "chan", capturedAt: T0 + 30_000, clipLengthSec: 10, result: { kind: "no-match" } });
    r.insertObservation({ id: "o3", providerId: "fake", channel: "chan", capturedAt: T0 + 60_000, clipLengthSec: 10,
      result: { kind: "error", reason: "rate-limited", message: "slow" } });
    expect(r.countObservations()).toEqual({ match: 1, "no-match": 1, error: 1 });
  });

  it("upserts plays and lists them newest first with derived fields", () => {
    const r = repo();
    r.upsertPlay(play(), { channel: "chan" });
    r.upsertPlay(play({ id: "play-2", estimatedStart: T0 + 300_000, confirmed: false }), { channel: "chan" });
    const all = r.listPlays({});
    expect(all.map((p) => p.id)).toEqual(["play-2", "play-1"]);
    expect(all[1]).toMatchObject({
      artist: "Artist", title: "Song", album: "Album", durationSec: 200, channel: "chan",
      estimatedStart: T0 + 500, detectedAt: T0 + 40_000, confirmations: 2, confirmed: true,
      closed: false, reviewStatus: "pending", playedSec: 40, startApproximate: false,
    });
  });

  it("filters plays: unconfirmed vs confirmed pending review", () => {
    const r = repo();
    r.upsertPlay(play(), { channel: "c" });
    r.upsertPlay(play({ id: "play-2", confirmed: false }), { channel: "c" });
    expect(r.listPlays({ filter: "unconfirmed" }).map((p) => p.id)).toEqual(["play-2"]);
    expect(r.listPlays({ filter: "pending" }).map((p) => p.id)).toEqual(["play-1"]);
  });

  it("updating a play keeps its original channel and review fields", () => {
    const r = repo();
    r.upsertPlay(play(), { channel: "first" });
    r.upsertPlay(play({ observationIds: ["o1", "o2", "o3"], closed: true, closedReason: "gap", closedAt: T0 + 200_000 }), { channel: "second" });
    const [row] = r.listPlays({});
    expect(row).toMatchObject({ channel: "first", confirmations: 3, closed: true, closedReason: "gap" });
  });

  it("reloads engine state: open plays and plays closed within the reopen window", () => {
    const r = repo();
    r.upsertPlay(play({ id: "open" }), {});
    r.upsertPlay(play({ id: "recent", closed: true, closedReason: "gap", closedAt: T0 - 5 * 60_000 }), {});
    r.upsertPlay(play({ id: "old", closed: true, closedReason: "gap", closedAt: T0 - 60 * 60_000 }), {});
    const state = r.loadEngineState(T0);
    expect(state.open.map((p) => p.id)).toEqual(["open"]);
    expect(state.recent.map((p) => p.id)).toEqual(["recent"]);
    expect(state.open[0]).toEqual(play({ id: "open" }));
  });
});

describe("Repository: metadata cache", () => {
  it("caches found and not-found durations with their fetch time", () => {
    const r = repo();
    expect(r.getCachedDuration("k")).toBeUndefined();
    r.setCachedDuration("k", 215, T0);
    r.setCachedDuration("none", undefined, T0);
    expect(r.getCachedDuration("k")).toEqual({ durationSec: 215, fetchedAt: T0 });
    expect(r.getCachedDuration("none")).toEqual({ fetchedAt: T0 });
  });
});

describe("Repository: stream timing and VODs", () => {
  const stream = { id: "s1", userId: "u1", login: "chan", startedAt: T0 - 3_600_000 };
  const timing = { streamLatencySec: 5, vodOffsetSec: -10 };

  it("stores the stream a play was heard on, and keeps the first one", () => {
    const r = repo();
    r.upsertPlay(play(), { channel: "chan", stream });
    r.upsertPlay(play(), { channel: "chan", stream: { ...stream, id: "s2" } });
    expect(r.listPlays({}, timing)[0]).toMatchObject({ streamId: "s1", streamStartedAt: T0 - 3_600_000 });
  });

  it("derives elapsed time and the VOD link once the VOD is found", () => {
    const r = repo();
    r.upsertPlay(play(), { channel: "chan", stream });
    expect(r.listPlays({}, timing)[0]).toMatchObject({ streamElapsedSec: 3595, vod: { status: "pending" } });
    r.setVod({ streamId: "s1", userId: "u1", videoId: "v9", status: "found", attempts: 1, checkedAt: T0 });
    // start T0+500 ms → 3600.5 s after stream start, minus 5 s latency → 3595 s; −10 s offset → 3585 s
    expect(r.listPlays({}, timing)[0]?.vod).toEqual({
      status: "found", videoId: "v9", timestampSec: 3585, url: "https://www.twitch.tv/videos/v9?t=59m45s",
      note: "The music may be silent in this VOD: Twitch mutes copyrighted songs, and many streamers keep music out of their VODs.",
    });
  });

  it("applies the per-play offset adjustment", () => {
    const r = repo();
    r.upsertPlay(play(), { channel: "chan", stream });
    r.setVod({ streamId: "s1", userId: "u1", videoId: "v9", status: "found", attempts: 1, checkedAt: T0 });
    expect(r.setVodOffsetAdjust("play-1", 30)).toBe(true);
    expect(r.listPlays({}, timing)[0]).toMatchObject({ vodOffsetAdjustSec: 30, vod: { timestampSec: 3615 } });
    expect(r.setVodOffsetAdjust("nope", 1)).toBe(false);
  });

  it("reports no VOD when none exists, and nothing when the stream is unknown", () => {
    const r = repo();
    r.upsertPlay(play(), { channel: "chan", stream });
    r.upsertPlay(play({ id: "play-2" }), { channel: "chan" });
    r.setVod({ streamId: "s1", userId: "u1", status: "none", attempts: 6, checkedAt: T0 });
    const [a, b] = [r.getPlay("play-1", timing), r.getPlay("play-2", timing)];
    expect(a?.vod).toEqual({ status: "none" });
    expect(b).toMatchObject({ streamId: null, streamElapsedSec: null, vod: null });
  });
});


describe("Repository: scrobble state", () => {
  const longPlay = (id: string, start: number) =>
    play({ id, estimatedStart: start, impliedStarts: [start], heardFrom: start + 10_000, heardUntil: start + 190_000 });

  it("lists approved, not deleted plays for scrobbling, oldest first", () => {
    const r = repo();
    r.upsertPlay(longPlay("b", T0 + 60_000), {});
    r.upsertPlay(longPlay("a", T0), {});
    r.upsertPlay(longPlay("c", T0 + 120_000), {});
    r.upsertPlay(longPlay("d", T0 + 180_000), {});
    for (const id of ["a", "b", "c"]) r.setReviewStatus(id, "approved", ["pending"]);
    r.setDeleted("c", true);
    expect(r.listApprovedPlays().map((p) => p.id)).toEqual(["a", "b"]);
  });

  it("records a scrobble result with a note, only for approved plays", () => {
    const r = repo();
    r.upsertPlay(longPlay("a", T0), {});
    expect(r.setScrobbleResult("a", "scrobbled", null)).toBe(false);
    r.setReviewStatus("a", "approved", ["pending"]);
    expect(r.setScrobbleResult("a", "rejected", "Last.fm ignored it: artist was filtered")).toBe(true);
    expect(r.getPlay("a")).toMatchObject({ reviewStatus: "rejected", reviewNote: "Last.fm ignored it: artist was filtered", scrobbledAt: null });
    r.setReviewStatus("a", "approved", ["rejected"]);
    expect(r.getPlay("a")?.reviewNote).toBeNull();
    r.setScrobbleResult("a", "scrobbled", null);
    expect(r.getPlay("a")).toMatchObject({ reviewStatus: "scrobbled", scrobbledAt: expect.any(Number) as number });
  });

  it("keeps a play approved with a note (e.g. Last.fm's daily limit)", () => {
    const r = repo();
    r.upsertPlay(longPlay("a", T0), {});
    r.setReviewStatus("a", "approved", ["pending"]);
    r.setScrobbleResult("a", "approved", "daily scrobble limit reached");
    expect(r.getPlay("a")).toMatchObject({ reviewStatus: "approved", reviewNote: "daily scrobble limit reached" });
  });

  it("makes a play older than Last.fm accepts ineligible, with the reason", () => {
    const old = new Repository(openDatabase(":memory:"), () => T0 + 15 * 24 * 3600_000);
    old.upsertPlay(longPlay("a", T0), {});
    expect(old.getPlay("a")?.eligibility).toMatchObject({ eligible: false, reason: expect.stringContaining("14 days") as string });
    const fresh = new Repository(openDatabase(":memory:"), () => T0 + 3600_000);
    fresh.upsertPlay(longPlay("a", T0), {});
    expect(fresh.getPlay("a")?.eligibility.eligible).toBe(true);
  });
});
