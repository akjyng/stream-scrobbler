/** Stream position and VOD link arithmetic (SPEC §5). Times are UTC ms; positions are seconds. */

/**
 * Seconds into the broadcast at which the song started. `estimatedStart` is when the viewer
 * heard it, which lags the broadcast by `latencySec`.
 */
export function streamElapsedSec(estimatedStart: number, streamStartedAt: number, latencySec: number): number {
  return Math.max(0, Math.floor((estimatedStart - latencySec * 1000 - streamStartedAt) / 1000));
}

/** VOD position to link to: elapsed time plus the global and per-entry offsets, never negative. */
export function vodTimestampSec(elapsedSec: number, vodOffsetSec: number, adjustSec: number): number {
  return Math.max(0, Math.floor(elapsedSec + vodOffsetSec + adjustSec));
}

/** Twitch's `t` parameter format: `1h2m3s`, `4m5s`, `6s`. */
export function formatTwitchTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${String(h)}h${String(m)}m${String(s)}s`;
  if (m > 0) return `${String(m)}m${String(s)}s`;
  return `${String(s)}s`;
}

/** Helix video `duration` (e.g. "1h0m5s", "3m21s") → seconds; undefined if malformed. */
export function parseTwitchDuration(duration: string): number | undefined {
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(duration);
  if (!m || duration === "") return undefined;
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

export function vodLink(videoId: string, timestampSec: number): string {
  return `https://www.twitch.tv/videos/${encodeURIComponent(videoId)}?t=${formatTwitchTime(timestampSec)}`;
}
