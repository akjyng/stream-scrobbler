import { describe, expect, it } from "vitest";
import { openDatabase } from "../../../src/app/db/database.js";
import { Repository } from "../../../src/app/db/repository.js";
import { HelixError, type Archive, type LiveStream } from "../../../src/app/twitch/helix.js";
import { StreamTracker } from "../../../src/app/twitch/streams.js";
import { VOD_RETRY_DELAYS_MIN, VodResolver } from "../../../src/app/twitch/vods.js";

const T0 = Date.UTC(2026, 11, 14, 19, 0, 0);
const live: LiveStream = { id: "s1", userId: "u1", login: "chan", startedAt: T0 - 3_600_000 };

function fakeHelix(streams: (LiveStream | null | Error)[], archives: (Archive | null | Error)[] = []) {
  let si = 0;
  let ai = 0;
  const calls = { streams: 0, archives: 0 };
  return {
    calls,
    getStream: () => {
      calls.streams++;
      const r = streams[Math.min(si++, streams.length - 1)];
      return r instanceof Error ? Promise.reject(r) : Promise.resolve(r ?? null);
    },
    findArchive: () => {
      calls.archives++;
      const r = archives[Math.min(ai++, archives.length - 1)];
      return r instanceof Error ? Promise.reject(r) : Promise.resolve(r ?? null);
    },
  };
}

describe("StreamTracker", () => {
  it("looks a channel up once and caches it for the refresh interval", async () => {
    let now = T0;
    const helix = fakeHelix([live, null]);
    const tracker = new StreamTracker(() => helix, { refreshSec: () => 120, now: () => now });
    expect(await tracker.current("chan")).toEqual({ status: "live", stream: live });
    now += 60_000;
    await tracker.current("chan");
    expect(helix.calls.streams).toBe(1);
    now += 61_000;
    expect(await tracker.current("chan")).toEqual({ status: "offline" });
    expect(helix.calls.streams).toBe(2);
  });

  it("keeps the last known live stream when Twitch errors, and reports unknown with none", async () => {
    let now = T0;
    const helix = fakeHelix([live, new HelixError("unavailable", "down")]);
    const tracker = new StreamTracker(() => helix, { refreshSec: () => 120, now: () => now });
    await tracker.current("chan");
    now += 200_000;
    expect(await tracker.current("chan")).toEqual({ status: "live", stream: live });
    const refusing = fakeHelix([new HelixError("auth", "bad secret")]);
    const fresh = new StreamTracker(() => refusing, { refreshSec: () => 120, now: () => now });
    expect(await fresh.current("chan")).toEqual({ status: "unknown", reason: "bad secret" });
  });

  it("without Twitch credentials, reports unknown and calls nothing", async () => {
    const tracker = new StreamTracker(() => undefined, { refreshSec: () => 120 });
    expect(await tracker.current("chan")).toEqual({ status: "unknown", reason: "Twitch isn't set up: add its keys under Settings" });
  });

  it("does not retry a failing lookup on every clip", async () => {
    let now = T0;
    const helix = fakeHelix([new HelixError("unavailable", "down"), live]);
    const tracker = new StreamTracker(() => helix, { refreshSec: () => 120, now: () => now });
    await tracker.current("chan");
    now += 30_000;
    await tracker.current("chan");
    expect(helix.calls.streams).toBe(1);
  });
});

describe("VodResolver", () => {
  function setup(archives: (Archive | null | Error)[]) {
    let now = T0;
    const repo = new Repository(openDatabase(":memory:"));
    const helix = fakeHelix([], archives);
    const resolver = new VodResolver(helix, repo, { now: () => now });
    return { repo, helix, resolver, advance: (ms: number) => { now += ms; }, now: () => now };
  }
  const archive: Archive = { id: "v1", durationSec: 9000, mutedSegments: null };

  it("finds the archive and stores it", async () => {
    const { repo, resolver } = setup([archive]);
    await resolver.ensure("s1", "u1");
    expect(repo.getVod("s1")).toMatchObject({ status: "found", videoId: "v1", attempts: 1 });
  });

  it("doesn't look up a found VOD again", async () => {
    const { helix, resolver } = setup([archive]);
    await resolver.ensure("s1", "u1");
    await resolver.ensure("s1", "u1");
    expect(helix.calls.archives).toBe(1);
  });

  it("retries a missing archive on a schedule, then gives up", async () => {
    const { repo, helix, resolver, advance } = setup([null]);
    await resolver.ensure("s1", "u1");
    expect(repo.getVod("s1")).toMatchObject({ status: "pending", attempts: 1 });
    await resolver.ensure("s1", "u1");
    expect(helix.calls.archives).toBe(1);
    for (const delay of VOD_RETRY_DELAYS_MIN) {
      advance(delay * 60_000);
      await resolver.tick();
    }
    expect(repo.getVod("s1")).toMatchObject({ status: "none", attempts: VOD_RETRY_DELAYS_MIN.length + 1 });
    advance(24 * 3_600_000);
    await resolver.tick();
    expect(helix.calls.archives).toBe(VOD_RETRY_DELAYS_MIN.length + 1);
  });

  it("a Twitch error doesn't use up an attempt", async () => {
    const { repo, resolver } = setup([new HelixError("unavailable", "down")]);
    await resolver.ensure("s1", "u1");
    expect(repo.getVod("s1")).toMatchObject({ status: "pending", attempts: 0 });
  });

  it("recheck looks again now: finds a late VOD, or notices a deleted one", async () => {
    const late = setup([null, archive]);
    await late.resolver.ensure("s1", "u1");
    await late.resolver.recheck("s1");
    expect(late.repo.getVod("s1")).toMatchObject({ status: "found", videoId: "v1" });

    const deleted = setup([archive, null]);
    await deleted.resolver.ensure("s1", "u1");
    await deleted.resolver.recheck("s1");
    expect(deleted.repo.getVod("s1")).toMatchObject({ status: "none" });
  });
});
