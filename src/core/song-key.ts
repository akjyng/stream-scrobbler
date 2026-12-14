/**
 * Grouping keys for recognised songs. Two detections with the same key are treated as the same
 * song, so normalisation removes the cosmetic differences recognition services produce:
 * case, accents, featured-artist credits, bracketed tags such as "(Remastered 2011)", and
 * " - Live/Remix/Edit…" suffixes. Keys are only for grouping; the original text is kept for display.
 */

// " - <suffix>" endings that describe a version of the song rather than a different song.
const VERSION_SUFFIX =
  /\s+-\s+.*\b(remaster(ed)?|live|edit|mix|remix|version|mono|stereo|demo|acoustic|instrumental|single|bonus)\b.*$/i;
const FEATURING = /\s+(feat\.?|ft\.?|featuring)\s+.*$/i;
const BRACKETED = /\s*[([{][^)\]}]*[)\]}]/g;

export function normaliseText(input: string): string {
  const plain = input
    .normalize("NFKD")
    .replace(/\p{M}/gu, "") // strip accents left as combining marks
    .toLowerCase();
  const cleaned = plain
    .replace(BRACKETED, " ")
    .replace(VERSION_SUFFIX, "")
    .replace(FEATURING, "")
    .replace(/&/g, " and ")
    .replace(/['’]/g, "") // "don't" → "dont"
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
  return cleaned.length > 0 ? cleaned : input.toLowerCase().trim();
}

export interface KeyedTrack {
  readonly artist: string;
  readonly title: string;
  readonly providerTrackId?: string;
}

/** `<provider>:id:<trackId>` when the provider gives a stable id, else normalised artist|title. */
export function songKey(providerId: string, track: KeyedTrack): string {
  if (track.providerTrackId !== undefined && track.providerTrackId !== "") {
    return `${providerId}:id:${track.providerTrackId}`;
  }
  return `t:${normaliseText(track.artist)}|${normaliseText(track.title)}`;
}
