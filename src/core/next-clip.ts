/**
 * When to take the next clip (SPEC §4). Until a song is confirmed, clips come at the normal
 * interval. After that most would only repeat what is known, so the next one waits for the
 * moment it can tell us something: when the song has played long enough to scrobble, or just
 * after it should have ended. The wait is capped so that a song skipped early is still noticed,
 * and so that the play isn't taken to have ended.
 */
import { neededSec } from "./eligibility.js";
import { playedSec, type Play, type PlaySettings } from "./plays.js";

export interface NextClipSettings extends Pick<PlaySettings, "playGapSec"> {
  readonly captureIntervalSec: number;
  /** Longest time between clips while a confirmed song plays. */
  readonly confirmedIntervalSec: number;
}

/** Aim just past a boundary, because positions are only accurate to about a second. */
const MARGIN_SEC = 1;
const AFTER_END_SEC = 2;

/** UTC ms to start the next clip after `play` was matched, or undefined for the normal interval. */
export function nextClipAt(play: Play, clipLengthSec: number, settings: NextClipSettings): number | undefined {
  const duration = play.track.durationSec;
  if (!play.confirmed || play.startApproximate || play.ignoreDuration || duration === undefined) return undefined;

  const soonest = play.lastMatchAt + settings.captureIntervalSec * 1000;
  const latest = play.lastMatchAt + Math.min(settings.confirmedIntervalSec, settings.playGapSec - clipLengthSec) * 1000;
  if (latest <= soonest) return undefined;

  const missing = neededSec(duration) - playedSec(play);
  const target =
    missing > 0
      ? play.heardUntil + (missing + MARGIN_SEC - clipLengthSec) * 1000
      : play.estimatedStart + (play.pausedMs ?? 0) + (duration + AFTER_END_SEC) * 1000;
  return Math.max(soonest, Math.min(latest, target));
}
