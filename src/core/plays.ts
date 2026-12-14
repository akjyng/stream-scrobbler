/**
 * The play engine (SPEC §4): turns a stream of recognition observations into plays, one per
 * playback of one song. Pure and deterministic: time comes only from observations (or the
 * `now` passed to `closeStale`), and ids from the injected generator.
 *
 * - **Implied start** = capturedAt − songOffset. Matches of the same song whose implied starts
 *   agree within `startToleranceSec` are the same play (deduplication); otherwise a new play.
 * - Providers without song offsets: same-song matches within `playGapSec` of the play's last
 *   match join it, and the start time is approximate (first detection).
 * - A play is **confirmed** at `minConfirmations` matches.
 * - A play is **closed** when a different confirmed play starts after its last match
 *   ("superseded"), when nothing has matched it for `playGapSec` ("gap"), or when its known
 *   duration has passed ("duration"). Recently closed plays can be **reopened** by a
 *   matching observation; a reopened play no longer trusts its duration for closing.
 */
import type { RecognisedTrack } from "@stream-scrobbler/provider-api";
import { songKey } from "./song-key.js";

export interface PlaySettings {
  readonly minConfirmations: number;
  readonly startToleranceSec: number;
  readonly playGapSec: number;
}

export const DEFAULT_PLAY_SETTINGS: PlaySettings = {
  minConfirmations: 2,
  startToleranceSec: 10,
  playGapSec: 90,
};

/** How long closed plays stay eligible for reopening. */
const RECENT_WINDOW_MS = 15 * 60_000;

/** A recognition outcome the engine cares about (errors and skipped clips never reach it). */
export interface EngineObservation {
  readonly observationId: string;
  readonly providerId: string;
  /** UTC ms when the clip started. */
  readonly capturedAt: number;
  readonly clipLengthSec: number;
  readonly result: { readonly kind: "match"; readonly track: RecognisedTrack } | { readonly kind: "no-match" };
}

export interface Play {
  readonly id: string;
  readonly songKey: string;
  readonly providerId: string;
  /** Display metadata: from the first match, with gaps filled from later ones. */
  readonly track: RecognisedTrack;
  readonly observationIds: readonly string[];
  /** Implied starts (UTC ms) of the matches that had a song offset. */
  readonly impliedStarts: readonly number[];
  /** UTC ms: median implied start, or first detection when no offsets are known. */
  readonly estimatedStart: number;
  readonly startApproximate: boolean;
  /** UTC ms: capture time of the earliest matching clip. */
  readonly detectedAt: number;
  readonly heardFrom: number;
  readonly heardUntil: number;
  /** UTC ms: capture time of the latest matching clip. */
  readonly lastMatchAt: number;
  readonly confirmed: boolean;
  readonly closed: boolean;
  readonly closedReason?: "superseded" | "gap" | "duration";
  readonly closedAt?: number;
  /** Set when a play was reopened after a duration close: its duration is evidently wrong. */
  readonly ignoreDuration: boolean;
}

export interface PlayState {
  readonly open: readonly Play[];
  /** Closed within RECENT_WINDOW_MS; may be reopened by a late or continuing match. */
  readonly recent: readonly Play[];
}

export type PlayEvent = {
  readonly type: "opened" | "updated" | "confirmed" | "closed" | "reopened";
  readonly play: Play;
};

export function emptyPlayState(): PlayState {
  return { open: [], recent: [] };
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const hi = sorted[mid] ?? 0;
  return sorted.length % 2 === 1 ? hi : ((sorted[mid - 1] ?? hi) + hi) / 2;
}

function closeReason(play: Play, now: number, settings: PlaySettings): Play["closedReason"] | null {
  const duration = play.track.durationSec;
  if (!play.ignoreDuration && duration !== undefined) {
    const end = play.estimatedStart + (duration + settings.startToleranceSec) * 1000;
    if (now > end) return "duration";
  }
  if (now - play.lastMatchAt > settings.playGapSec * 1000) return "gap";
  return null;
}

/** Close open plays that have ended by `now`, and forget closed plays too old to reopen. */
export function closeStale(
  state: PlayState,
  now: number,
  settings: PlaySettings,
): { state: PlayState; events: PlayEvent[] } {
  const events: PlayEvent[] = [];
  const open: Play[] = [];
  const recent = state.recent.filter((p) => now - (p.closedAt ?? now) <= RECENT_WINDOW_MS);
  for (const play of state.open) {
    const reason = closeReason(play, now, settings);
    if (reason) {
      const closed: Play = { ...play, closed: true, closedReason: reason, closedAt: now };
      events.push({ type: "closed", play: closed });
      recent.push(closed);
    } else {
      open.push(play);
    }
  }
  return { state: { open, recent }, events };
}

/** Does observation (key, implied start or capture time) belong to `play`? */
function belongs(play: Play, key: string, implied: number | undefined, capturedAt: number, settings: PlaySettings): boolean {
  if (play.songKey !== key) return false;
  if (implied !== undefined && play.impliedStarts.length > 0) {
    return Math.abs(implied - play.estimatedStart) <= settings.startToleranceSec * 1000;
  }
  return Math.abs(capturedAt - play.lastMatchAt) <= settings.playGapSec * 1000;
}

function mergeTrack(base: RecognisedTrack, extra: RecognisedTrack): RecognisedTrack {
  const merged: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(extra)) {
    if (merged[k] === undefined && v !== undefined && k !== "songOffsetSec") merged[k] = v;
  }
  return merged as unknown as RecognisedTrack;
}

function withoutOffset(track: RecognisedTrack): RecognisedTrack {
  const { songOffsetSec, ...rest } = track;
  return rest;
}

function addMatch(play: Play, obs: EngineObservation, track: RecognisedTrack, implied: number | undefined, settings: PlaySettings): Play {
  const impliedStarts = implied === undefined ? play.impliedStarts : [...play.impliedStarts, implied];
  const observationIds = [...play.observationIds, obs.observationId];
  const detectedAt = Math.min(play.detectedAt, obs.capturedAt);
  return {
    ...play,
    track: mergeTrack(play.track, track),
    observationIds,
    impliedStarts,
    estimatedStart: impliedStarts.length > 0 ? median(impliedStarts) : detectedAt,
    startApproximate: impliedStarts.length === 0,
    detectedAt,
    heardFrom: Math.min(play.heardFrom, obs.capturedAt),
    heardUntil: Math.max(play.heardUntil, obs.capturedAt + obs.clipLengthSec * 1000),
    lastMatchAt: Math.max(play.lastMatchAt, obs.capturedAt),
    confirmed: play.confirmed || observationIds.length >= settings.minConfirmations,
  };
}

/** Apply one observation. Returns the new state and what changed, in order. */
export function applyObservation(
  state: PlayState,
  obs: EngineObservation,
  settings: PlaySettings,
  nextId: () => string,
): { state: PlayState; events: PlayEvent[] } {
  const staled = closeStale(state, obs.capturedAt, settings);
  const events = [...staled.events];
  let open = [...staled.state.open];
  let recent = [...staled.state.recent];
  if (obs.result.kind !== "match") return { state: { open, recent }, events };

  const track = obs.result.track;
  const key = songKey(obs.providerId, track);
  const offset = track.songOffsetSec;
  const implied = offset === undefined ? undefined : obs.capturedAt - offset * 1000;

  let play: Play;
  const openIndex = open.findIndex((p) => belongs(p, key, implied, obs.capturedAt, settings));
  const recentIndex = openIndex >= 0 ? -1 : recent.findIndex((p) => belongs(p, key, implied, obs.capturedAt, settings));

  if (openIndex >= 0) {
    const before = open[openIndex] as Play;
    play = addMatch(before, obs, track, implied, settings);
    open[openIndex] = play;
    events.push({ type: play.confirmed && !before.confirmed ? "confirmed" : "updated", play });
  } else if (recentIndex >= 0) {
    const before = recent[recentIndex] as Play;
    recent = recent.filter((_, i) => i !== recentIndex);
    const { closedReason, closedAt, ...reopened } = before;
    const wasDurationClose = before.closedReason === "duration";
    play = addMatch(
      { ...reopened, closed: false, ignoreDuration: before.ignoreDuration || wasDurationClose },
      obs,
      track,
      implied,
      settings,
    );
    open.push(play);
    events.push({ type: "reopened", play });
    if (play.confirmed && !before.confirmed) events.push({ type: "confirmed", play });
  } else {
    play = {
      id: nextId(),
      songKey: key,
      providerId: obs.providerId,
      track: withoutOffset(track),
      observationIds: [obs.observationId],
      impliedStarts: implied === undefined ? [] : [implied],
      estimatedStart: implied ?? obs.capturedAt,
      startApproximate: implied === undefined,
      detectedAt: obs.capturedAt,
      heardFrom: obs.capturedAt,
      heardUntil: obs.capturedAt + obs.clipLengthSec * 1000,
      lastMatchAt: obs.capturedAt,
      confirmed: settings.minConfirmations <= 1,
      closed: false,
      ignoreDuration: false,
    };
    open.push(play);
    events.push({ type: "opened", play });
    if (play.confirmed) events.push({ type: "confirmed", play });
  }

  // A newly confirmed play supersedes other plays whose last match came before it started.
  if (events.some((e) => e.type === "confirmed" && e.play.id === play.id)) {
    const confirmedPlay = play;
    const keep: Play[] = [];
    for (const other of open) {
      if (other.id !== confirmedPlay.id && other.lastMatchAt < confirmedPlay.estimatedStart) {
        const closed: Play = { ...other, closed: true, closedReason: "superseded", closedAt: obs.capturedAt };
        events.push({ type: "closed", play: closed });
        recent.push(closed);
      } else {
        keep.push(other);
      }
    }
    open = keep;
  }
  return { state: { open, recent }, events };
}

/**
 * Seconds of the song actually heard (a lower bound, SPEC §4): the heard span clipped to
 * [estimatedStart, estimatedStart + duration]; without a duration, only the start bound applies.
 */
export function playedSec(play: Pick<Play, "estimatedStart" | "heardFrom" | "heardUntil"> & { readonly track: RecognisedTrack }): number {
  const duration = play.track.durationSec;
  const end = duration === undefined ? play.heardUntil : Math.min(play.heardUntil, play.estimatedStart + duration * 1000);
  const start = Math.max(play.heardFrom, play.estimatedStart);
  return Math.max(0, Math.floor((end - start) / 1000));
}
