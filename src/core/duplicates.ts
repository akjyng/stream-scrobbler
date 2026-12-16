/**
 * Finds plays that look like the same song recorded twice: the same artist and title, starting
 * close together. It is only a hint, as a streamer may really have repeated the song.
 */
import { normaliseText } from "./song-key.js";

export interface DuplicateCandidate {
  readonly id: string;
  readonly artist: string;
  readonly title: string;
  /** UTC ms. */
  readonly start: number;
  /** Whether another play can be a duplicate of this one (not so for a single, unconfirmed match). */
  readonly counts: boolean;
}

/** Long enough for a song, a talk over it and a second detection. */
export const DUPLICATE_WINDOW_MS = 15 * 60_000;

/** For each play that has one, the closest play of the same song within the window. */
export function findDuplicates<T extends DuplicateCandidate>(plays: readonly T[]): Map<string, T> {
  const songs = new Map<string, T[]>();
  for (const p of plays) {
    const key = `${normaliseText(p.artist)}|${normaliseText(p.title)}`;
    const same = songs.get(key);
    if (same) same.push(p);
    else songs.set(key, [p]);
  }
  const found = new Map<string, T>();
  for (const same of songs.values()) {
    if (same.length < 2) continue;
    for (const p of same) {
      const away = (o: T) => Math.abs(o.start - p.start);
      const closest = same
        .filter((o) => o.id !== p.id && o.counts && away(o) <= DUPLICATE_WINDOW_MS)
        .sort((a, b) => away(a) - away(b))[0];
      if (closest) found.set(p.id, closest);
    }
  }
  return found;
}
