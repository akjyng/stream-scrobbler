import { describe, expect, it } from "vitest";
import type { RecognisedTrack } from "@stream-scrobbler/provider-api";
import {
  DEFAULT_PLAY_SETTINGS,
  applyObservation,
  closeStale,
  emptyPlayState,
  playedSec,
  type EngineObservation,
  type Play,
  type PlayEvent,
  type PlayState,
} from "../../../src/core/plays.js";

const T0 = Date.UTC(2026, 11, 14, 20, 0, 0);
const s = (sec: number) => T0 + sec * 1000;
const songA: RecognisedTrack = { artist: "Artist A", title: "Song A", durationSec: 200 };
const songB: RecognisedTrack = { artist: "Artist B", title: "Song B", durationSec: 180 };

let counter = 0;
const nextId = () => `play-${String(++counter)}`;

function matchAt(sec: number, track: RecognisedTrack, songOffsetSec?: number): EngineObservation {
  return {
    observationId: `obs-${String(sec)}`,
    providerId: "p",
    capturedAt: s(sec),
    clipLengthSec: 10,
    result: { kind: "match", track: songOffsetSec === undefined ? track : { ...track, songOffsetSec } },
  };
}
const noMatchAt = (sec: number): EngineObservation => ({
  observationId: `obs-${String(sec)}`, providerId: "p", capturedAt: s(sec), clipLengthSec: 10, result: { kind: "no-match" },
});

/** Feed observations in order; return final state and all events. */
function run(observations: EngineObservation[], settings = DEFAULT_PLAY_SETTINGS) {
  let state: PlayState = emptyPlayState();
  const events: PlayEvent[] = [];
  for (const o of observations) {
    const r = applyObservation(state, o, settings, nextId);
    state = r.state;
    events.push(...r.events);
  }
  return { state, events };
}
const types = (events: PlayEvent[]) => events.map((e) => `${e.type}:${e.play.track.title}`);
const openPlays = (st: PlayState) => st.open;

describe("play engine: implied start, grouping and confirmation", () => {
  it("a first match opens an unconfirmed play with start = capture time − song offset", () => {
    const { state, events } = run([matchAt(100, songA, 40)]);
    expect(types(events)).toEqual(["opened:Song A"]);
    const [play] = openPlays(state);
    expect(play).toMatchObject({ confirmed: false, estimatedStart: s(60), startApproximate: false, detectedAt: s(100) });
  });

  it("a second consistent match confirms the same play (dedup)", () => {
    const { state, events } = run([matchAt(100, songA, 40), matchAt(130, songA, 71)]);
    expect(types(events)).toEqual(["opened:Song A", "confirmed:Song A"]);
    expect(openPlays(state)).toHaveLength(1);
    expect(openPlays(state)[0]?.observationIds).toEqual(["obs-100", "obs-130"]);
  });

  it("further matches update without re-confirming", () => {
    const { events } = run([matchAt(100, songA, 40), matchAt(130, songA, 70), matchAt(160, songA, 100)]);
    expect(types(events)).toEqual(["opened:Song A", "confirmed:Song A", "updated:Song A"]);
  });

  it("estimates the start as the median implied start (robust to one bad offset)", () => {
    // implied starts: 60, 62, 68 → median 62
    const { state } = run([matchAt(100, songA, 40), matchAt(130, songA, 68), matchAt(160, songA, 92)]);
    expect(openPlays(state)[0]?.estimatedStart).toBe(s(62));
  });

  it("matches that disagree on the start, and no pause explains it, are one play but don't confirm it", () => {
    // implied 60 vs 85: 25 s later, but only 10 s passed between the clips
    const { state } = run([matchAt(100, songA, 40), matchAt(110, songA, 25)]);
    expect(openPlays(state)).toHaveLength(1);
    expect(openPlays(state)[0]).toMatchObject({ confirmed: false, estimatedStart: s(60) });
  });

  it("the same song played again later is a new play", () => {
    const { events } = run([
      matchAt(100, songA, 40), matchAt(130, songA, 70),
      matchAt(1000, songA, 20), matchAt(1030, songA, 50),
    ]);
    expect(types(events).filter((t) => t.startsWith("confirmed"))).toEqual(["confirmed:Song A", "confirmed:Song A"]);
  });

  it("talk-over gaps (no-match clips) do not split a play", () => {
    const { state } = run([matchAt(100, songA, 40), noMatchAt(130), noMatchAt(160), matchAt(190, songA, 130)]);
    expect(openPlays(state)).toHaveLength(1);
    expect(openPlays(state)[0]?.confirmed).toBe(true);
  });

  it("respects a configurable confirmation threshold", () => {
    const settings = { ...DEFAULT_PLAY_SETTINGS, minConfirmations: 3 };
    const two = run([matchAt(100, songA, 40), matchAt(130, songA, 70)], settings);
    expect(openPlays(two.state)[0]?.confirmed).toBe(false);
    const three = run([matchAt(100, songA, 40), matchAt(130, songA, 70), matchAt(160, songA, 100)], settings);
    expect(openPlays(three.state)[0]?.confirmed).toBe(true);
  });

  it("joins an out-of-order observation and updates detection and heard-from times", () => {
    const { state } = run([matchAt(130, songA, 70), matchAt(100, songA, 40)]);
    const [play] = openPlays(state);
    expect(play).toMatchObject({ confirmed: true, detectedAt: s(100), heardFrom: s(100), heardUntil: s(140) });
  });

  it("fills missing metadata from later matches", () => {
    const { state } = run([matchAt(100, { artist: "Artist A", title: "Song A" }, 40), matchAt(130, { ...songA, album: "Album" }, 70)]);
    expect(openPlays(state)[0]?.track).toMatchObject({ album: "Album", durationSec: 200 });
  });
});

describe("play engine: closing plays", () => {
  it("a newly confirmed different song closes the previous play as superseded", () => {
    // Song A's duration is unknown, so only superseding (not duration or gap) can close it here.
    const a = { artist: "Artist A", title: "Song A" };
    const { events, state } = run([
      matchAt(100, a, 40), matchAt(130, a, 70), matchAt(160, a, 100), matchAt(190, a, 130), matchAt(220, a, 160), matchAt(250, a, 190),
      matchAt(280, songB, 10), matchAt(310, songB, 40),
    ]);
    expect(types(events)).toContain("closed:Song A");
    expect(events.find((e) => e.type === "closed")?.play.closedReason).toBe("superseded");
    expect(openPlays(state).map((p) => p.track.title)).toEqual(["Song B"]);
  });

  it("an unconfirmed false positive does not close the real play", () => {
    const { state } = run([matchAt(100, songA, 40), matchAt(130, songB, 5), matchAt(160, songA, 100)]);
    const titles = openPlays(state).map((p) => `${p.track.title}:${String(p.confirmed)}`).sort();
    expect(titles).toEqual(["Song A:true", "Song B:false"]);
  });

  it("closes a play when nothing has matched it for playGapSec", () => {
    const { events } = run([matchAt(100, songA, 40), noMatchAt(150), noMatchAt(200)]);
    expect(types(events)).toEqual(["opened:Song A", "closed:Song A"]);
    expect(events[1]?.play.closedReason).toBe("gap");
  });

  it("closes a play once its known duration has elapsed (plus tolerance)", () => {
    const short = { ...songA, durationSec: 60 };
    const { events } = run([matchAt(100, short, 40), matchAt(130, short, 70), noMatchAt(140)]);
    // start 60 + duration 60 + tolerance 10 = 130 < 140
    expect(events.at(-1)).toMatchObject({ type: "closed", play: { closedReason: "duration" } });
  });

  it("reopens a recently closed play instead of duplicating it", () => {
    const wrongDuration = { ...songA, durationSec: 30 };
    const { events, state } = run([matchAt(100, wrongDuration, 40), matchAt(130, wrongDuration, 70), matchAt(160, wrongDuration, 100)]);
    expect(types(events)).toContain("reopened:Song A");
    // Once reopened, the wrong duration is ignored: no close/reopen churn on later matches.
    expect(types(events).filter((t) => t.startsWith("closed"))).toHaveLength(1);
    expect(types(events).at(-1)).toBe("updated:Song A");
    expect(openPlays(state)).toHaveLength(1);
    expect(openPlays(state)[0]?.observationIds).toHaveLength(3);
  });

  it("closeStale closes plays by the clock even without new observations", () => {
    const { state } = run([matchAt(100, songA, 40)]);
    const r = closeStale(state, s(300), DEFAULT_PLAY_SETTINGS);
    expect(types(r.events)).toEqual(["closed:Song A"]);
    expect(r.state.open).toHaveLength(0);
  });
});

describe("play engine: providers without song offsets", () => {
  it("groups by gap, marks the start approximate and still needs confirmations", () => {
    const { state, events } = run([matchAt(100, songA), noMatchAt(130), matchAt(160, songA)]);
    expect(types(events)).toEqual(["opened:Song A", "confirmed:Song A"]);
    expect(openPlays(state)[0]).toMatchObject({ estimatedStart: s(100), startApproximate: true });
  });

  it("starts a new play after a gap longer than playGapSec", () => {
    const { events } = run([matchAt(100, songA), matchAt(400, songA)]);
    expect(types(events)).toEqual(["opened:Song A", "closed:Song A", "opened:Song A"]);
  });
});

describe("playedSec", () => {
  const base: Pick<Play, "estimatedStart" | "heardFrom" | "heardUntil"> & { track: RecognisedTrack } = {
    estimatedStart: s(0), heardFrom: s(30), heardUntil: s(150), track: songA,
  };

  it("is the heard span within the song", () => {
    expect(playedSec(base)).toBe(120);
  });

  it("is capped at the song's end", () => {
    expect(playedSec({ ...base, heardUntil: s(260) })).toBe(200 - 30);
  });

  it("does not count time before the estimated start", () => {
    expect(playedSec({ ...base, heardFrom: s(-20) })).toBe(150);
  });

  it("uses the heard span when duration is unknown", () => {
    expect(playedSec({ ...base, track: { artist: "a", title: "t" } })).toBe(120);
  });

  it("is never negative", () => {
    expect(playedSec({ ...base, heardFrom: s(300), heardUntil: s(310) })).toBe(0);
  });
});

describe("play engine: pauses within a song", () => {
  // Real case: matches at offsets 17, 49, 81 s, then (after a 20 s pause) at 125 s.
  const paused = () => [matchAt(100, songA, 17), matchAt(132, songA, 49), matchAt(164, songA, 81), matchAt(228, songA, 125)];

  it("a later implied start of the same song, explained by the time since the last match, is a resume, not a new play", () => {
    const { state, events } = run(paused());
    expect(types(events)).toEqual(["opened:Song A", "confirmed:Song A", "updated:Song A", "updated:Song A"]);
    expect(state.open).toHaveLength(1);
    expect(state.open[0]).toMatchObject({ estimatedStart: s(83), pausedMs: 20_000, heardUntil: s(238) });
    expect(state.open[0]?.observationIds).toHaveLength(4);
  });

  it("later matches after the pause line up with the shifted position", () => {
    const { state } = run([...paused(), matchAt(260, songA, 157)]);
    expect(state.open).toHaveLength(1);
    expect(state.open[0]?.pausedMs).toBe(20_000);
    expect(state.open[0]?.estimatedStart).toBe(s(83));
  });

  it("matches alternating between two positions (a repeated section of the song) stay one play", () => {
    // Real case: offsets 23, 36, 87, 100 s at 32 s intervals imply starts 77, 96, 77, 95 s.
    const { state } = run([matchAt(100, songA, 23), matchAt(132, songA, 36), matchAt(164, songA, 87), matchAt(195, songA, 100)]);
    expect(state.open).toHaveLength(1);
    expect(state.open[0]?.observationIds).toHaveLength(4);
    expect(state.open[0]?.estimatedStart).toBe(s(77));
  });

  it("the pause extends when the play is expected to end", () => {
    // duration 200 s, start 83 s, paused 20 s: ends at 303 s (+10 s tolerance) instead of 283 s.
    const { state } = run([...paused(), matchAt(290, songA, 187)]);
    expect(state.open).toHaveLength(1);
    expect(state.open[0]).toMatchObject({ estimatedStart: s(83), pausedMs: 20_000 });
    expect(closeStale(state, s(312), DEFAULT_PLAY_SETTINGS).state.open).toHaveLength(1);
    expect(closeStale(state, s(314), DEFAULT_PLAY_SETTINGS).events.map((e) => e.play.closedReason)).toEqual(["duration"]);
  });

  it("playedSec doesn't count the pause as listening", () => {
    const track = { artist: "a", title: "t", durationSec: 200 };
    // heard from the start to the end (200 s of song + 60 s paused)
    expect(playedSec({ estimatedStart: s(0), heardFrom: s(0), heardUntil: s(300), pausedMs: 60_000, track })).toBe(200);
    // heard until 250 s: 190 s of the song
    expect(playedSec({ estimatedStart: s(0), heardFrom: s(0), heardUntil: s(250), pausedMs: 60_000, track })).toBe(190);
  });

  it("plays stored before pauses were tracked still load (no pausedMs)", () => {
    expect(playedSec({ estimatedStart: s(0), heardFrom: s(0), heardUntil: s(300), track: { artist: "a", title: "t", durationSec: 200 } })).toBe(200);
  });
});

describe("play engine: one play per playing of a song", () => {
  const heard = [matchAt(100, songA, 17), matchAt(132, songA, 49)]; // starts at 83 s

  it("a reload that skips ahead stays one play, with the earliest start", () => {
    // Real case: the position jumps 14 s ahead while reloading.
    const { state, events } = run([...heard, matchAt(190, songA, 121), matchAt(220, songA, 151)]);
    expect(events.filter((e) => e.type === "opened")).toHaveLength(1);
    expect(state.open).toHaveLength(1);
    expect(state.open[0]).toMatchObject({ confirmed: true, estimatedStart: s(69), pausedMs: 14_000 });
    expect(state.open[0]?.observationIds).toHaveLength(4);
  });

  it("a reload that goes back keeps the earliest start", () => {
    const { state } = run([...heard, matchAt(142, songA, 34)]); // 25 s later in only 10 s
    expect(state.open).toHaveLength(1);
    expect(state.open[0]?.estimatedStart).toBe(s(83));
  });

  it("several reloads still give one play", () => {
    const { state } = run([...heard, matchAt(150, songA, 81), matchAt(165, songA, 70), matchAt(180, songA, 125), matchAt(190, songA, 107)]);
    expect(state.open).toHaveLength(1);
    expect(state.open[0]?.estimatedStart).toBe(s(55));
  });

  it("a match far from the others joins a confirmed play without moving it", () => {
    const { state } = run([...heard, matchAt(164, songA, 180), matchAt(196, songA, 113)]); // implies 67 s before the start
    expect(state.open).toHaveLength(1);
    expect(state.open[0]).toMatchObject({ estimatedStart: s(83) });
    expect(state.open[0]?.pausedMs ?? 0).toBe(0);
  });

  it("an unconfirmed match far off doesn't hold back the right ones", () => {
    const { state } = run([matchAt(100, songA, 170), matchAt(132, songA, 49), matchAt(164, songA, 81)]);
    expect(state.open.find((p) => p.confirmed)).toMatchObject({ estimatedStart: s(83) });
  });

  it("rejoins a play that was closed while the page was reloading", () => {
    const { state, events } = run([...heard, matchAt(240, songA, 171)]);
    expect(types(events)).toContain("reopened:Song A");
    expect(state.open).toHaveLength(1);
    expect(state.recent).toHaveLength(0);
  });

  it("the song on repeat is a new play each time, even with a crossfade", () => {
    const { events } = run([...heard, matchAt(290, songA, 15), matchAt(320, songA, 45)]); // starts 192 s later
    expect(types(events).filter((t) => t.startsWith("confirmed"))).toHaveLength(2);
  });
});
