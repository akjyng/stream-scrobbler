/** Track duration from Apple's public iTunes Search API (no key; keep volume low, ~20/min). */
import { z } from "zod";
import { normaliseText } from "../../core/song-key.js";
import type { MetadataSource, TrackQuery } from "./duration-lookup.js";

const responseSchema = z.object({
  results: z.array(
    z.looseObject({
      artistName: z.string(),
      trackName: z.string(),
      trackTimeMillis: z.number().positive().optional(),
    }),
  ),
});

export class ItunesSource implements MetadataSource {
  constructor(private readonly fetchFn: typeof fetch = fetch) {}

  async lookupDuration(query: TrackQuery, signal: AbortSignal): Promise<number | undefined> {
    const url = new URL("https://itunes.apple.com/search");
    url.searchParams.set("term", `${query.artist} ${query.title}`);
    url.searchParams.set("media", "music");
    url.searchParams.set("entity", "song");
    url.searchParams.set("limit", "10");
    const res = await this.fetchFn(url, { signal });
    if (!res.ok) throw new Error(`iTunes Search returned HTTP ${String(res.status)}`);
    const parsed = responseSchema.safeParse(await res.json());
    if (!parsed.success) throw new Error(`unexpected iTunes Search response: ${parsed.error.message}`);

    const artist = normaliseText(query.artist);
    const title = normaliseText(query.title);
    const hit = parsed.data.results.find(
      (r) => r.trackTimeMillis !== undefined && normaliseText(r.artistName) === artist && normaliseText(r.trackName) === title,
    );
    return hit?.trackTimeMillis === undefined ? undefined : hit.trackTimeMillis / 1000;
  }
}
