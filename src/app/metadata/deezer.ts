/** Album covers from Deezer's public search API (no key; allows 50 requests per 5 seconds). */
import { z } from "zod";
import { coverOn, pickCover, type ArtworkQuery, type ArtworkSource } from "./artwork.js";

// Errors come with HTTP 200 and an `error` instead of `data`.
const responseSchema = z.union([
  z.object({ error: z.looseObject({ message: z.string() }) }),
  z.object({
    data: z.array(
      z.looseObject({
        title: z.string(),
        artist: z.looseObject({ name: z.string() }),
        album: z.looseObject({ title: z.string().optional(), cover_medium: z.string().nullish() }),
      }),
    ),
  }),
]);

export class DeezerSource implements ArtworkSource {
  constructor(private readonly fetchFn: typeof fetch = fetch) {}

  async lookupArtwork(query: ArtworkQuery, signal: AbortSignal): Promise<string | undefined> {
    const url = new URL("https://api.deezer.com/search");
    url.searchParams.set("q", `${query.artist} ${query.title}`);
    url.searchParams.set("limit", "10");
    const res = await this.fetchFn(url, { signal });
    if (!res.ok) throw new Error(`Deezer returned HTTP ${String(res.status)}`);
    const parsed = responseSchema.safeParse(await res.json());
    if (!parsed.success) throw new Error(`unexpected Deezer response: ${parsed.error.message}`);
    if ("error" in parsed.data) throw new Error(`Deezer: ${parsed.data.error.message}`);
    return pickCover(
      query,
      parsed.data.data.map((r) => ({ artist: r.artist.name, title: r.title, album: r.album.title, url: coverOn("dzcdn.net", r.album.cover_medium ?? undefined) })),
    );
  }
}
