/**
 * Track-duration lookup for providers that don't report it (SPEC §3.6). An internal, fixed chain of
 * sources (not a plugin point, see decision 0018), with a SQLite cache. Found durations are kept
 * for 30 days and misses for a day; lookups that failed with errors are not cached. Never throws.
 */
import type { Repository } from "../db/repository.js";
import { normaliseText } from "../../core/song-key.js";

export interface TrackQuery {
  readonly artist: string;
  readonly title: string;
}

export interface MetadataSource {
  /** Duration in seconds, or undefined if the source has no match. Throws on errors. */
  lookupDuration(query: TrackQuery, signal: AbortSignal): Promise<number | undefined>;
}

const FOUND_TTL_MS = 30 * 24 * 3_600_000;
const MISS_TTL_MS = 24 * 3_600_000;

export class DurationLookup {
  private readonly now: () => number;
  private readonly timeoutMs: number;

  constructor(
    private readonly sources: readonly MetadataSource[],
    private readonly cache: Pick<Repository, "getCachedDuration" | "setCachedDuration">,
    options: { readonly now?: () => number; readonly timeoutMs?: number } = {},
  ) {
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? 5000;
  }

  async lookup(query: TrackQuery): Promise<number | undefined> {
    const key = `${normaliseText(query.artist)}|${normaliseText(query.title)}`;
    const now = this.now();
    const cached = this.cache.getCachedDuration(key);
    if (cached) {
      const ttl = cached.durationSec === undefined ? MISS_TTL_MS : FOUND_TTL_MS;
      if (now - cached.fetchedAt < ttl) return cached.durationSec;
    }

    let errored = false;
    for (const source of this.sources) {
      try {
        const found = await this.withTimeout(source, query);
        if (found !== undefined) {
          this.cache.setCachedDuration(key, found, now);
          return found;
        }
      } catch {
        errored = true;
      }
    }
    if (!errored) this.cache.setCachedDuration(key, undefined, now);
    return undefined;
  }

  private async withTimeout(source: MetadataSource, query: TrackQuery): Promise<number | undefined> {
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        ac.abort();
        reject(new Error("metadata lookup timed out"));
      }, this.timeoutMs);
    });
    try {
      return await Promise.race([source.lookupDuration(query, ac.signal), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
