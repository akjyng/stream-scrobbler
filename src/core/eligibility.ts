/**
 * Last.fm scrobble rules (SPEC §6): the track must be longer than 30 seconds, and it must have
 * played for half its duration or 4 minutes, whichever comes first. With no known duration,
 * only the 4-minute rule can be shown to hold.
 */
export interface Eligibility {
  readonly eligible: boolean;
  readonly reason: string;
}

const MIN_TRACK_SEC = 30;
const ALWAYS_ENOUGH_SEC = 240;

/** Seconds of a track that must have played for it to count. */
export function neededSec(durationSec: number): number {
  return Math.min(Math.ceil(durationSec / 2), ALWAYS_ENOUGH_SEC);
}

export function scrobbleEligibility(play: { readonly durationSec: number | undefined; readonly playedSec: number }): Eligibility {
  const { durationSec, playedSec } = play;
  if (durationSec === undefined) {
    return playedSec >= ALWAYS_ENOUGH_SEC
      ? { eligible: true, reason: `duration unknown; heard ${String(playedSec)} s (needs ${String(ALWAYS_ENOUGH_SEC)} s)` }
      : { eligible: false, reason: `duration unknown; heard ${String(playedSec)} s, needs ${String(ALWAYS_ENOUGH_SEC)} s (4 minutes)` };
  }
  if (durationSec <= MIN_TRACK_SEC) return { eligible: false, reason: `track is ${String(MIN_TRACK_SEC)} s or shorter (Last.fm needs over ${String(MIN_TRACK_SEC)} s)` };
  const needed = neededSec(durationSec);
  const dur = String(Math.round(durationSec));
  if (playedSec >= needed) return { eligible: true, reason: `heard ${String(playedSec)} s of ${dur} s (needs ${String(needed)} s)` };
  const why = needed === ALWAYS_ENOUGH_SEC ? "4 minutes" : "half the track";
  return { eligible: false, reason: `heard ${String(playedSec)} s of ${dur} s; needs ${String(needed)} s (${why})` };
}
