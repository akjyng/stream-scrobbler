import { describe, expect, it } from "vitest";
import { openDatabase } from "../../../src/app/db/database.js";
import { Repository } from "../../../src/app/db/repository.js";
import { ArtworkLookup, type ArtworkSource } from "../../../src/app/metadata/artwork.js";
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
