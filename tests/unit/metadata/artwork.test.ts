import { describe, expect, it } from "vitest";
import { openDatabase } from "../../../src/app/db/database.js";
import { Repository } from "../../../src/app/db/repository.js";
import { ArtworkLookup, FallbackArtwork, PlayCovers, ProviderArtwork, type ArtworkSource, type CoverPlay } from "../../../src/app/metadata/artwork.js";
import { DeezerSource } from "../../../src/app/metadata/deezer.js";
import { ItunesSource } from "../../../src/app/metadata/itunes.js";

const ART = "https://is1-ssl.mzstatic.com/image/thumb/Music/a/b.jpg/100x100bb.jpg";
const result = (over: object = {}) => ({ artistName: "Daft Punk", trackName: "Get Lucky", collectionName: "Random Access Memories", artworkUrl100: ART, ...over });
const itunes = (results: object[]) => new ItunesSource(() => Promise.resolve(new Response(JSON.stringify({ results }))));
const signal = () => new AbortController().signal;
const song = { artist: "Daft Punk", title: "Get Lucky" };

describe("ItunesSource.lookupArtwork", () => {
  it("returns a larger version of the matching song's cover", async () => {
    expect(await itunes([result()]).lookupArtwork(song, signal())).toBe(ART.replace("100x100bb", "200x200bb"));
  });

  it("prefers the album the play names", async () => {
    const other = ART.replace("/b.jpg/", "/single.jpg/");
    const src = itunes([result({ collectionName: "Get Lucky - Single", artworkUrl100: other }), result()]);
    expect(await src.lookupArtwork({ ...song, album: "Random Access Memories" }, signal())).toContain("/b.jpg/");
    expect(await src.lookupArtwork(song, signal())).toContain("/single.jpg/");
  });

  it("ignores other songs and artists", async () => {
    expect(await itunes([result({ artistName: "Covers Band" }), result({ trackName: "Da Funk" })]).lookupArtwork(song, signal())).toBeUndefined();
  });

  it.each(["http://is1-ssl.mzstatic.com/100x100bb.jpg", "https://evil.example/100x100bb.jpg", "https://mzstatic.com.evil.example/x.jpg", "nonsense"])(
    "ignores an image address outside Apple's image servers: %s",
    async (artworkUrl100) => {
      expect(await itunes([result({ artworkUrl100 })]).lookupArtwork(song, signal())).toBeUndefined();
    },
  );
});

describe("DeezerSource.lookupArtwork", () => {
  const COVER = "https://cdn-images.dzcdn.net/images/cover/121c/250x250-000000-80-0-0.jpg";
  const track = (over: object = {}) => ({ title: "Phases", artist: { name: "PRETTYMUCH" }, album: { title: "Phases", cover_medium: COVER }, ...over });
  const deezer = (body: object) => new DeezerSource(() => Promise.resolve(new Response(JSON.stringify(body))));
  const query = { artist: "PRETTYMUCH", title: "Phases" };

  it("returns the matching song's cover, preferring the album the play names", async () => {
    const single = COVER.replace("121c", "999s");
    const src = deezer({ data: [track({ album: { title: "Single", cover_medium: single } }), track()] });
    expect(await src.lookupArtwork(query, signal())).toBe(single);
    expect(await src.lookupArtwork({ ...query, album: "Phases" }, signal())).toBe(COVER);
  });

  it("ignores covers by others, and images from elsewhere", async () => {
    expect(await deezer({ data: [track({ artist: { name: "Chiptune Punks" } })] }).lookupArtwork(query, signal())).toBeUndefined();
    expect(await deezer({ data: [track({ album: { title: "Phases", cover_medium: "https://evil.example/a.jpg" } })] }).lookupArtwork(query, signal())).toBeUndefined();
    expect(await deezer({ data: [track({ album: { title: "Phases", cover_medium: "" } })] }).lookupArtwork(query, signal())).toBeUndefined();
  });

  it("treats Deezer's errors, which come with HTTP 200, as errors and not as a miss", async () => {
    await expect(deezer({ error: { type: "Exception", message: "Quota limit exceeded", code: 4 } }).lookupArtwork(query, signal())).rejects.toThrow(/Quota/);
  });
});

describe("FallbackArtwork", () => {
  const source = (answer: string | undefined | Error): ArtworkSource & { asked: number } => ({
    asked: 0,
    lookupArtwork() {
      this.asked += 1;
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  });

  it("asks the next source only when the one before has nothing", async () => {
    const second = source("b");
    expect(await new FallbackArtwork([source("a"), second]).lookupArtwork(song, signal())).toBe("a");
    expect(second.asked).toBe(0);
    expect(await new FallbackArtwork([source(undefined), second]).lookupArtwork(song, signal())).toBe("b");
    expect(await new FallbackArtwork([source(undefined), source(undefined)]).lookupArtwork(song, signal())).toBeUndefined();
  });

  it("still asks the next source after an error, but doesn't call that a miss", async () => {
    expect(await new FallbackArtwork([source(new Error("429")), source("b")]).lookupArtwork(song, signal())).toBe("b");
    await expect(new FallbackArtwork([source(new Error("429")), source(undefined)]).lookupArtwork(song, signal())).rejects.toThrow("429");
  });
});

describe("covers from the recognition provider", () => {
  const play = (over: Partial<CoverPlay> = {}): CoverPlay => ({
    ...song, album: null, providerId: "p", edited: [], track: { ...song, artworkUrl: ART }, ...over,
  });

  describe("PlayCovers", () => {
    const looked: string[] = [];
    const covers = new PlayCovers({ get: (q) => { looked.push(q.title); return "looked-up"; } });

    it("uses the cover that came with the match, without looking anything up", () => {
      expect(covers.get(play())).toBe(ART);
      expect(looked).toEqual([]);
    });
    it("looks it up when there is none, or it's on a server the page doesn't load from", () => {
      expect(covers.get(play({ track: song }))).toBe("looked-up");
      expect(covers.get(play({ track: { ...song, artworkUrl: "https://evil.example/a.jpg" } }))).toBe("looked-up");
      expect(covers.get(play({ track: { ...song, artworkUrl: "http://lis.tn/a" } }))).toBe("looked-up");
    });
    it("looks it up when the song was corrected: the match was wrong, and so is its cover", () => {
      for (const field of ["artist", "title", "album"] as const) expect(covers.get(play({ edited: [field] }))).toBe("looked-up");
      expect(covers.get(play({ edited: ["estimatedStart"] }))).toBe(ART);
    });
  });

  describe("ProviderArtwork", () => {
    const source = (answer: string | undefined) => {
      const asked: string[] = [];
      return { asked, src: new ProviderArtwork({ findArtwork: (id) => { asked.push(id); return Promise.resolve(answer); } }) };
    };
    it("asks the provider that recognised the song", async () => {
      const { src, asked } = source("https://lis.tn/X?thumb");
      expect(await src.lookupArtwork(play(), signal())).toBe("https://lis.tn/X?thumb");
      expect(asked).toEqual(["p"]);
      expect(await source("https://evil.example/x").src.lookupArtwork(play(), signal())).toBeUndefined();
    });
    it("doesn't ask about corrected songs, or ones it knows nothing about", async () => {
      const { src, asked } = source("https://lis.tn/X?thumb");
      expect(await src.lookupArtwork(play({ edited: ["title"] }), signal())).toBeUndefined();
      expect(await src.lookupArtwork(song, signal())).toBeUndefined();
      expect(asked).toEqual([]);
    });
  });
});

function setup(answer: (n: number) => string | undefined | Error) {
  let now = Date.UTC(2026, 11, 17);
  const asked: string[] = [];
  const source: ArtworkSource = {
    lookupArtwork: (q) => {
      asked.push(q.title);
      const a = answer(asked.length);
      return a instanceof Error ? Promise.reject(a) : Promise.resolve(a);
    },
  };
  const waits: number[] = [];
  const art = new ArtworkLookup(source, new Repository(openDatabase(":memory:")), {
    now: () => now,
    wait: (ms) => { waits.push(ms); now += ms; return Promise.resolve(); },
  });
  return { art, asked, waits, advance: (ms: number) => { now += ms; } };
}

describe("ArtworkLookup", () => {
  it("answers null at first, looks the cover up in the background, then has it", async () => {
    const { art, asked } = setup(() => "https://x.mzstatic.com/1.jpg");
    expect(art.get(song)).toBeNull();
    expect(art.get(song)).toBeNull();
    await art.idle();
    expect(art.get(song)).toBe("https://x.mzstatic.com/1.jpg");
    expect(asked).toEqual(["Get Lucky"]);
  });

  it("spaces out requests", async () => {
    const { art, waits } = setup(() => undefined);
    for (const title of ["A", "B", "C"]) art.get({ artist: "X", title });
    await art.idle();
    expect(waits).toHaveLength(3);
    expect(Math.min(...waits)).toBeGreaterThanOrEqual(3000);
  });

  it("remembers a miss for a week, then asks again", async () => {
    const { art, asked, advance } = setup((n) => (n === 1 ? undefined : "https://x.mzstatic.com/2.jpg"));
    art.get(song);
    await art.idle();
    art.get(song);
    await art.idle();
    expect(asked).toHaveLength(1);
    advance(8 * 24 * 3_600_000);
    art.get(song);
    await art.idle();
    expect(art.get(song)).toBe("https://x.mzstatic.com/2.jpg");
  });

  it("drops the queue and pauses after an error, then tries again", async () => {
    const { art, asked, advance } = setup((n) => (n === 1 ? new Error("429") : "https://x.mzstatic.com/3.jpg"));
    for (const title of ["A", "B"]) art.get({ artist: "X", title });
    await art.idle();
    expect(asked).toEqual(["A"]);
    art.get({ artist: "X", title: "A" });
    await art.idle();
    expect(asked).toEqual(["A"]);
    advance(5 * 60_000);
    art.get({ artist: "X", title: "A" });
    await art.idle();
    expect(asked).toEqual(["A", "A"]);
  });

  it("keeps covers of different albums apart", async () => {
    const { art, asked } = setup((n) => `https://x.mzstatic.com/${String(n)}.jpg`);
    art.get({ ...song, album: "One" });
    art.get({ ...song, album: "Two" });
    await art.idle();
    expect(asked).toHaveLength(2);
    expect(art.get({ ...song, album: "One" })).not.toBe(art.get({ ...song, album: "Two" }));
  });
});
