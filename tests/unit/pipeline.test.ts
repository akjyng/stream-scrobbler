import { describe, expect, it } from "vitest";
import type { AudioClip } from "@stream-scrobbler/provider-api";
import { createFakeProvider, type FakeProviderOptions } from "@stream-scrobbler/provider-fake";
import { openDatabase } from "../../src/app/db/database.js";
import { Repository } from "../../src/app/db/repository.js";
import { RecognitionPipeline } from "../../src/app/pipeline.js";
import { ProviderHost } from "../../src/app/providers/host.js";
import { DEFAULT_PLAY_SETTINGS } from "../../src/core/plays.js";

const T0 = Date.UTC(2026, 11, 14, 21, 0, 0);
const match = (offset: number, extra: object = {}) =>
  ({ kind: "match", track: { artist: "Artist", title: "Song", songOffsetSec: offset, ...extra } }) as const;

let setups = 0;

function setup(fakeOpts: FakeProviderOptions = {}, opts: { repo?: Repository; lookup?: (q: { artist: string; title: string }) => Promise<number | undefined> } = {}) {
  let now = T0;
  let n = 0;
  const prefix = `s${String(++setups)}`;
  const repo = opts.repo ?? new Repository(openDatabase(":memory:"), () => now);
  const fake = createFakeProvider(fakeOpts);
  const host = new ProviderHost({
    loaded: [{ status: "loaded", packageName: "fake", source: "bundled", provider: fake }],
    active: "fake",
    settingsStore: repo.providerSettings,
    usageStore: repo.usageStore,
    env: {},
    fetch: () => Promise.reject(new Error("offline")),
    now: () => now,
    capturePrefs: () => ({ captureIntervalSec: 30 }),
    userDailyCap: () => undefined,
  });
  const lookups: string[] = [];
  const pipeline = new RecognitionPipeline({
    repo,
    host,
    durations: {
      lookup: (q) => {
        lookups.push(`${q.artist} - ${q.title}`);
        return opts.lookup ? opts.lookup(q) : Promise.resolve(undefined);
      },
    },
    playSettings: () => DEFAULT_PLAY_SETTINGS,
    now: () => now,
    newId: () => `${prefix}-${String(++n)}`,
  });
  const clip = (atSec: number, overrides: Partial<AudioClip> = {}): AudioClip => ({
    pcm: new Int16Array(16000 * 10), sampleRate: 16000, channels: 1, capturedAt: T0 + atSec * 1000, ...overrides,
  });
  return { repo, pipeline, fake, clip, lookups, setNow: (sec: number) => { now = T0 + sec * 1000; } };
}

describe("RecognitionPipeline", () => {
  it("turns two consistent matches into one confirmed play with detection and start times", async () => {
    const { pipeline, repo, clip, setNow } = setup({ script: [match(40), match(70)] });
    setNow(110);
    await pipeline.handleClip({ channel: "chan" }, clip(100));
    setNow(140);
    const out = await pipeline.handleClip({ channel: "chan" }, clip(130));
    expect(out).toMatchObject({ outcome: "match", play: { confirmed: true } });
    const [play] = repo.listPlays({});
    expect(play).toMatchObject({
      artist: "Artist", title: "Song", channel: "chan", confirmed: true, confirmations: 2,
      detectedAt: T0 + 100_000, estimatedStart: T0 + 60_000,
    });
    expect(repo.countObservations()).toEqual({ match: 2 });
  });

  it("records no-match and error outcomes but not skipped clips", async () => {
    const { pipeline, repo, clip } = setup({ script: [{ kind: "no-match" }, { kind: "error", reason: "transient", message: "blip" }] });
    expect((await pipeline.handleClip({ channel: "c" }, clip(0))).outcome).toBe("no-match");
    expect((await pipeline.handleClip({ channel: "c" }, clip(30))).outcome).toBe("error");
    expect((await pipeline.handleClip({ channel: "c" }, clip(60, { sampleRate: 44100 }))).outcome).toBe("skipped");
    expect(repo.countObservations()).toEqual({ "no-match": 1, error: 1 });
  });

  it("looks up a missing duration once per new match and stores it on the play", async () => {
    const { pipeline, repo, clip, lookups } = setup({ script: [match(40), match(70)] }, { lookup: () => Promise.resolve(215) });
    await pipeline.handleClip({}, clip(100));
    await pipeline.handleClip({}, clip(130));
    expect(repo.listPlays({})[0]?.durationSec).toBe(215);
    expect(lookups.length).toBeGreaterThanOrEqual(1);
  });

  it("does not look up a duration the provider already gave", async () => {
    const { pipeline, clip, lookups } = setup({ script: [match(40, { durationSec: 180 })] });
    await pipeline.handleClip({}, clip(100));
    expect(lookups).toEqual([]);
  });

  it("keeps working when the duration lookup fails", async () => {
    const { pipeline, repo, clip } = setup({ script: [match(40)] }, { lookup: () => Promise.reject(new Error("down")) });
    expect((await pipeline.handleClip({}, clip(100))).outcome).toBe("match");
    expect(repo.listPlays({})).toHaveLength(1);
  });

  it("processes concurrent clips one at a time", async () => {
    const { pipeline, repo, clip } = setup({ script: [{ delayMs: 20, result: match(40) }, match(70)] });
    await Promise.all([pipeline.handleClip({}, clip(100)), pipeline.handleClip({}, clip(130))]);
    expect(repo.listPlays({})).toHaveLength(1);
    expect(repo.listPlays({})[0]?.confirmed).toBe(true);
  });

  it("resumes open plays after a restart", async () => {
    const first = setup({ script: [match(40)] });
    await first.pipeline.handleClip({ channel: "c" }, first.clip(100));
    const second = setup({ script: [match(70)] }, { repo: first.repo });
    second.pipeline.init();
    await second.pipeline.handleClip({ channel: "c" }, second.clip(130));
    const plays = first.repo.listPlays({});
    expect(plays).toHaveLength(1);
    expect(plays[0]?.confirmed).toBe(true);
  });

  it("tick() closes stale plays in the database", async () => {
    const { pipeline, repo, clip } = setup({ script: [match(40)] });
    await pipeline.handleClip({}, clip(100));
    await pipeline.tick(T0 + 500_000);
    expect(repo.listPlays({})[0]).toMatchObject({ closed: true, closedReason: "gap" });
  });
});
