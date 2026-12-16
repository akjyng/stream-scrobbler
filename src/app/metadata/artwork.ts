/**
 * Album covers for the review page. `get` answers from the cache straight away; unknown songs are
 * looked up in the background, one at a time and slowly, because Apple allows about 20 searches
 * a minute and the length lookups share that allowance. The page picks covers up as it refreshes.
 */
import type { RecognisedTrack } from "@stream-scrobbler/provider-api";
import { normaliseText } from "../../core/song-key.js";
import type { Repository } from "../db/repository.js";

export interface ArtworkQuery {
  readonly artist: string;
  readonly title: string;
  readonly album?: string | null;
  /** For songs a provider recognised: which one, and what it answered. */
  readonly providerId?: string;
  readonly track?: RecognisedTrack;
  readonly edited?: readonly string[];
}

/** A play, as far as covers are concerned. */
export type CoverPlay = ArtworkQuery & Required<Pick<ArtworkQuery, "providerId" | "track" | "edited">>;

export interface ArtworkSource {
  /** An image URL, or undefined if the source has no match. Throws on errors. */
  lookupArtwork(query: ArtworkQuery, signal: AbortSignal): Promise<string | undefined>;
}

/** "A, B & C" and "A feat. B" → "a": services credit guests differently. */
const mainArtist = (artist: string) => normaliseText(artist.split(/,|;|&|\+|\s(?:feat\.?|ft\.?|featuring|and|x|with)\s/i)[0] ?? artist);

export interface CoverCandidate {
  readonly artist: string;
  readonly title: string;
  readonly album: string | undefined;
  readonly url: string | undefined;
}

/** The cover of the same song by the same main artist, from the play's album if possible. */
export function pickCover(query: ArtworkQuery, candidates: readonly CoverCandidate[]): string | undefined {
  const title = normaliseText(query.title);
  const artist = mainArtist(query.artist);
  const album = normaliseText(query.album ?? "");
  const same = candidates.filter((c) => c.url !== undefined && normaliseText(c.title) === title && mainArtist(c.artist) === artist);
  return (same.find((c) => album !== "" && normaliseText(c.album ?? "") === album) ?? same[0])?.url;
}

/** Where covers may come from: Apple, Deezer, Spotify and AudD's song pages. The page loads images from nowhere else. */
export const COVER_DOMAINS = ["mzstatic.com", "dzcdn.net", "scdn.co", "lis.tn"] as const;

/** `url` if it is an https address on `domain` or a subdomain. */
export function coverOn(domain: (typeof COVER_DOMAINS)[number], url: string | undefined): string | undefined {
  if (url === undefined || !URL.canParse(url)) return undefined;
  const u = new URL(url);
  return u.protocol === "https:" && (u.hostname === domain || u.hostname.endsWith(`.${domain}`)) ? u.href : undefined;
}

const allowedCover = (url: string | undefined) => COVER_DOMAINS.map((d) => coverOn(d, url)).find((u) => u !== undefined);

/** Whether the song is still what the provider said: a corrected one needs another cover. */
const asRecognised = (q: ArtworkQuery) => !["artist", "title", "album"].some((field) => q.edited?.includes(field));

/** The cover the provider sent with its match, or else one that is looked up. */
export class PlayCovers {
  constructor(private readonly lookup: Pick<ArtworkLookup, "get">) {}

  get(play: CoverPlay): string | null {
    return (asRecognised(play) ? allowedCover(play.track.artworkUrl) : undefined) ?? this.lookup.get(play);
  }
}

/** Asks the provider that recognised the song, for providers that can find covers separately. */
export class ProviderArtwork implements ArtworkSource {
  constructor(private readonly host: { findArtwork(providerId: string, track: RecognisedTrack, signal: AbortSignal): Promise<string | undefined> }) {}

  async lookupArtwork(query: ArtworkQuery, signal: AbortSignal): Promise<string | undefined> {
    if (query.providerId === undefined || query.track === undefined || !asRecognised(query)) return undefined;
    return allowedCover(await this.host.findArtwork(query.providerId, query.track, signal));
  }
}

/** Asks each source in turn until one has a cover. */
export class FallbackArtwork implements ArtworkSource {
  constructor(private readonly sources: readonly ArtworkSource[]) {}

  async lookupArtwork(query: ArtworkQuery, signal: AbortSignal): Promise<string | undefined> {
    const errors: unknown[] = [];
    for (const source of this.sources) {
      try {
        const url = await source.lookupArtwork(query, signal);
        if (url !== undefined) return url;
      } catch (e) {
        errors.push(e);
      }
    }
    if (errors.length > 0) throw errors[0]; // not a miss: a source couldn't answer
    return undefined;
  }
}

const SPACING_MS = 4000;
const TIMEOUT_MS = 8000;
const ERROR_PAUSE_MS = 5 * 60_000;
const MISS_TTL_MS = 7 * 24 * 3_600_000;

const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms).unref();
  });

export class ArtworkLookup {
  private readonly queue = new Map<string, ArtworkQuery>();
  private running: Promise<void> | undefined;
  private pausedUntil = 0;
  private readonly now: () => number;
  private readonly wait: (ms: number) => Promise<void>;

  constructor(
    private readonly source: ArtworkSource,
    private readonly cache: Pick<Repository, "getCachedArtwork" | "setCachedArtwork">,
    options: { readonly now?: () => number; readonly wait?: (ms: number) => Promise<void> } = {},
  ) {
    this.now = options.now ?? Date.now;
    this.wait = options.wait ?? pause;
  }

  /** The cover if known, else null (and a lookup is queued when one is due). */
  get(query: ArtworkQuery): string | null {
    const key = [query.artist, query.title, query.album ?? ""].map(normaliseText).join("|");
    const cached = this.cache.getCachedArtwork(key);
    if (cached && (cached.url !== null || this.now() - cached.fetchedAt < MISS_TTL_MS)) return cached.url;
    if (this.now() >= this.pausedUntil) {
      this.queue.set(key, query);
      this.running ??= this.work().finally(() => {
        this.running = undefined;
      });
    }
    return null;
  }

  /** Resolves when no lookup is queued or running. */
  async idle(): Promise<void> {
    await this.running;
  }

  private async work(): Promise<void> {
    for (;;) {
      await this.wait(SPACING_MS);
      const next = this.queue.entries().next().value;
      if (!next) return;
      const [key, query] = next;
      try {
        const url = await this.source.lookupArtwork(query, AbortSignal.timeout(TIMEOUT_MS));
        this.cache.setCachedArtwork(key, url ?? null, this.now());
        this.queue.delete(key);
      } catch {
        // Offline or asked too often: forget the queue; the page asks again after the pause.
        this.queue.clear();
        this.pausedUntil = this.now() + ERROR_PAUSE_MS;
      }
      if (this.queue.size === 0) return;
    }
  }
}
