import { describe, expect, it } from "vitest";
import type { RecognisedTrack } from "@stream-scrobbler/provider-api";
import { nextClipAt, type NextClipSettings } from "../../src/core/next-clip.js";
import { scrobbleEligibility } from "../../src/core/eligibility.js";
import { applyObservation, DEFAULT_PLAY_SETTINGS, emptyPlayState, playedSec, type Play } from "../../src/core/plays.js";

const SETTINGS: NextClipSettings = { captureIntervalSec: 30, confirmedIntervalSec: 75, playGapSec: 90 };
const CLIP = 10;
const track: RecognisedTrack = { artist: "A", title: "T", durationSec: 240 };
/** A confirmed play that started at 0 and has been heard from 5 s to `untilSec`. */
const play = (untilSec: number, over: Partial<Play> = {}): Play => ({
  id: "p", songKey: "k", providerId: "x", track, observationIds: ["1", "2"], impliedStarts: [0, 0], estimatedStart: 0, startApproximate: false,
  detectedAt: 5000, heardFrom: 5000, heardUntil: untilSec * 1000, lastMatchAt: (untilSec - CLIP) * 1000, confirmed: true, closed: false, ignoreDuration: false, ...over,
});
const at = (p: Play, s: Partial<NextClipSettings> = {}) => {
  const ms = nextClipAt(p, CLIP, { ...SETTINGS, ...s });
  return ms === undefined ? undefined : ms / 1000;
};

describe("nextClipAt", () => {
  it("waits longer once a song is confirmed", () => {
    expect(at(play(45))).toBe(110); // last clip began at 35 s
  });

  it("comes back as soon as the song can qualify, if that's sooner", () => {
    // Needs 120 s heard from 5 s: a clip ending just past 125 s. Last clip began at 60 s.
    expect(at(play(70))).toBe(116);
  });

  it("checks just after the song should have ended", () => {
    expect(at(play(200))).toBe(242);
  });

  it("gets the qualifying clip of a short song before it ends", () => {
    const short = { ...track, durationSec: 100 };
    const next = at(play(45, { track: short })) ?? 0;
    expect(next).toBe(65);
    expect(next + CLIP).toBeLessThan(100);
  });

  it("never goes faster than the normal interval", () => {
    expect(at(play(238))).toBe(258);
  });

  it.each([
    ["the play isn't confirmed", play(45, { confirmed: false }), {}],
    ["the length is unknown", play(45, { track: { artist: "A", title: "T" } }), {}],
    ["the length has proved wrong", play(45, { ignoreDuration: true }), {}],
    ["the position in the song is unknown", play(45, { startApproximate: true }), {}],
    ["the setting isn't above the normal interval", play(45), { confirmedIntervalSec: 30 }],
  ])("keeps the normal interval when %s", (_why, p, s) => {
    expect(at(p, s)).toBeUndefined();
  });

  it("stays inside the gap that would end the play", () => {
    expect(at(play(45), { confirmedIntervalSec: 600 })).toBe(115);
    expect(at(play(45), { playGapSec: 35 })).toBeUndefined();
  });

  it("allows for a pause", () => {
    expect(at(play(220, { pausedMs: 20_000 }))).toBe(262);
  });
});

/** Play songs back to back through the engine, as the capture loop would. */
function listen(durations: number[], saving: boolean, missed: (clip: number) => boolean = () => false) {
  let state = emptyPlayState();
  let clips = 0;
  let id = 0;
  const plays = new Map<string, Play>();
  const total = durations.reduce((a, b) => a + b, 0);
  for (let t = 5; t < total - CLIP; ) {
    let start = 0;
    let n = 0;
    while (start + (durations[n] ?? Infinity) <= t) start += durations[n++] ?? 0;
    const durationSec = durations[n] ?? 0;
    const heard = !missed(clips);
    const r = applyObservation(state, {
      observationId: `o${String(clips++)}`, providerId: "x", capturedAt: t * 1000, clipLengthSec: CLIP,
      result: heard ? { kind: "match", track: { artist: "A", title: `Song ${String(n)}`, durationSec, songOffsetSec: t - start } } : { kind: "no-match" },
    }, DEFAULT_PLAY_SETTINGS, () => `p${String(++id)}`);
    state = r.state;
    for (const e of r.events) plays.set(e.play.id, e.play);
    const current = r.events.map((e) => e.play).find((p) => p.observationIds.includes(`o${String(clips - 1)}`));
    const next = saving && current ? nextClipAt(current, CLIP, SETTINGS) : undefined;
    t = Math.max(t + 30, next === undefined ? 0 : next / 1000);
  }
  const eligible = [...plays.values()].filter((p) => scrobbleEligibility({ durationSec: p.track.durationSec, playedSec: playedSec(p) }).eligible).length;
  return { clips, plays: plays.size, eligible };
}

describe("listening to a whole set", () => {
  const set = [200, 185, 240, 150, 320, 95, 210, 175, 260, 130, 225, 190];

  it("finds the same songs, all still scrobblable, with far fewer clips", () => {
    const normal = listen(set, false);
    const saving = listen(set, true);
    expect(saving).toMatchObject({ plays: normal.plays, eligible: normal.eligible });
    expect(normal.eligible).toBe(set.length);
    expect(saving.clips).toBeLessThan(normal.clips * 0.7);
  });

  it("doesn't split songs when some clips are missed", () => {
    expect(listen(set, true, (n) => n % 5 === 4).plays).toBe(set.length);
  });
});
