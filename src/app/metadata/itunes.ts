/** Track duration and album cover from Apple's public iTunes Search API (no key; keep volume low, ~20/min). */
import { z } from "zod";
import { normaliseText } from "../../core/song-key.js";
import { coverOn, pickCover, type ArtworkQuery, type ArtworkSource } from "./artwork.js";
import type { MetadataSource, TrackQuery } from "./duration-lookup.js";

const responseSchema = z.object({
  results: z.array(
    z.looseObject({
      artistName: z.string(),
      trackName: z.string(),
      trackTimeMillis: z.number().positive().optional(),
      collectionName: z.string().optional(),
      artworkUrl100: z.string().optional(),
    }),
  ),
});

export class ItunesSource implements MetadataSource, ArtworkSource {
  constructor(private readonly fetchFn: typeof fetch = fetch) {}

  async lookupArtwork(query: ArtworkQuery, signal: AbortSignal): Promise<string | undefined> {
    const results = await this.search(query, signal);
    return pickCover(
      query,
      results.map((r) => ({
        artist: r.artistName,
        title: r.trackName,
        album: r.collectionName,
        url: coverOn("mzstatic.com", r.artworkUrl100)?.replace("100x100bb", "200x200bb"),
      })),
    );
  }

  async lookupDuration(query: TrackQuery, signal: AbortSignal): Promise<number | undefined> {
    const artist = normaliseText(query.artist);
    const title = normaliseText(query.title);
    const hit = (await this.search(query, signal)).find(
      (r) => r.trackTimeMillis !== undefined && normaliseText(r.artistName) === artist && normaliseText(r.trackName) === title,
    );
    return hit?.trackTimeMillis === undefined ? undefined : hit.trackTimeMillis / 1000;
  }

  private async search(query: TrackQuery, signal: AbortSignal) {
    const url = new URL("https://itunes.apple.com/search");
    url.searchParams.set("term", `${query.artist} ${query.title}`);
    url.searchParams.set("media", "music");
    url.searchParams.set("entity", "song");
    url.searchParams.set("limit", "10");
    const res = await this.fetchFn(url, { signal });
    if (!res.ok) throw new Error(`iTunes Search returned HTTP ${String(res.status)}`);
    const parsed = responseSchema.safeParse(await res.json());
    if (!parsed.success) throw new Error(`unexpected iTunes Search response: ${parsed.error.message}`);
    return parsed.data.results;
  }
}
