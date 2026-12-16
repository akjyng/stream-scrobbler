/**
 * Album covers for the review page. `get` answers from the cache straight away; unknown songs are
 * looked up in the background, one at a time and slowly, because Apple allows about 20 searches
 * a minute and the length lookups share that allowance. The page picks covers up as it refreshes.
 */
import { normaliseText } from "../../core/song-key.js";
import type { Repository } from "../db/repository.js";

export interface ArtworkQuery {
  readonly artist: string;
  readonly title: string;
  readonly album?: string | null;
}

export interface ArtworkSource {
  /** An image URL, or undefined if the source has no match. Throws on errors. */
  lookupArtwork(query: ArtworkQuery, signal: AbortSignal): Promise<string | undefined>;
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
