import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateManifest, validateResult, type ProviderContext, type RecognitionResult } from "@stream-scrobbler/provider-api";
import { sine } from "@stream-scrobbler/provider-testkit";
import provider, { PLACEHOLDERS, encodeWav, parseTimecode } from "../src/index.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8");

interface Sent { url: string; form: FormData }

function ctx(respond: () => Response | Promise<Response>, sent: Sent[] = [], settings: Record<string, string> = { apiToken: "tok" }): ProviderContext {
  return {
    settings,
    log: () => undefined,
    fetch: async (input, init) => {
      sent.push({ url: input instanceof Request ? input.url : input.toString(), form: init?.body as FormData });
      return respond();
    },
  };
}
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { "content-type": "application/json" } });

const clip = { pcm: sine(440, 1, { sampleRate: 44100, channels: 1 }), sampleRate: 44100, channels: 1 as const, capturedAt: Date.UTC(2026, 11, 14) };
const signal = new AbortController().signal;

async function recognise(c: ProviderContext): Promise<RecognitionResult> {
  const instance = await provider.create(c);
  const result = await instance.recognise(clip, { signal });
  expect(validateResult(result)).toEqual([]);
  return result;
}

describe("manifest", () => {
  it("is valid and matches the spec", () => {
    expect(validateManifest(provider.manifest)).toEqual([]);
    expect(provider.manifest).toMatchObject({
      id: "audd", official: true,
      audio: { sampleRate: 44100, channels: 1, clipLengthSec: { min: 5, max: 12, default: 10 } },
      limits: { minIntervalSec: 15, billing: "per-request" },
      capabilities: { songOffset: true, duration: true },
    });
    expect(provider.manifest.settings).toEqual([expect.objectContaining({ key: "apiToken", type: "secret", required: true })]);
  });
});

describe("request", () => {
  it("posts a WAV file with the token and asks for Apple Music and Spotify metadata", async () => {
    const sent: Sent[] = [];
    await recognise(ctx(json(fixture("no-match")), sent));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe("https://api.audd.io/");
    const form = sent[0]?.form;
    expect(form?.get("api_token")).toBe("tok");
    expect(form?.get("return")).toBe("apple_music,spotify");
    const file = form?.get("file");
    expect(file).toBeInstanceOf(Blob);
    const bytes = new Uint8Array(await (file as Blob).arrayBuffer());
    expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe("RIFF");
    expect(bytes.length).toBe(44 + clip.pcm.length * 2);
  });
});

describe("responses", () => {
  it("maps a full match", async () => {
    expect(await recognise(ctx(json(fixture("match"))))).toEqual({
      kind: "match",
      track: {
        artist: "Imagine Dragons", title: "Warriors", album: "Warriors", releaseYear: 2014,
        songOffsetSec: 31, durationSec: 170.799, isrc: "USUM71414137",
        links: [
          { label: "song.link", url: "https://lis.tn/Warriors" },
          { label: "Apple Music", url: "https://music.apple.com/example" },
          { label: "Spotify", url: "https://open.spotify.com/track/example" },
        ],
      },
    });
  });

  it("maps a match without metadata blocks, dropping empty fields", async () => {
    expect(await recognise(ctx(json(fixture("match-minimal"))))).toEqual({
      kind: "match",
      track: { artist: "Some Artist", title: "Some Song", songOffsetSec: 3725, links: [{ label: "song.link", url: "https://lis.tn/x" }] },
    });
  });

  it("passes on the cover it was sent, preferring Apple Music's", async () => {
    const body = JSON.parse(fixture("match")) as { result: { apple_music: Record<string, unknown>; spotify: Record<string, unknown> } };
    const artwork = async () => {
      const r = await recognise(ctx(json(JSON.stringify(body))));
      return r.kind === "match" ? r.track.artworkUrl : undefined;
    };
    body.result.spotify.album = { images: [{ url: "https://i.scdn.co/image/640", width: 640 }, { url: "https://i.scdn.co/image/300", width: 300 }, { url: "https://i.scdn.co/image/64", width: 64 }] };
    expect(await artwork()).toBe("https://i.scdn.co/image/300");
    body.result.apple_music.artwork = { url: "https://is2-ssl.mzstatic.com/a/b.jpg/{w}x{h}bb.jpeg", width: 1500 };
    expect(await artwork()).toBe("https://is2-ssl.mzstatic.com/a/b.jpg/200x200bb.jpeg");
    body.result.apple_music.artwork = { url: 5 };
    body.result.spotify.album = { images: "none" };
    expect(await artwork()).toBeUndefined();
  });

  it("treats success with a null result as no match", async () => {
    expect(await recognise(ctx(json(fixture("no-match"))))).toEqual({ kind: "no-match" });
  });

  it("treats a match without artist or title (custom catalogue) as no match", async () => {
    expect(await recognise(ctx(json('{"status":"success","result":{"artist":null,"title":null,"audio_id":5,"timecode":"00:10"}}')))).toEqual({ kind: "no-match" });
  });

  it.each([
    [900, "Invalid API token", "auth"],
    [901, "No api_token passed, and the limit was reached", "auth"],
    [500, "Invalid audio file", "bad-input"],
    [400, "Audio file too large", "bad-input"],
    [700, "You haven't sent a file", "bad-input"],
    [300, "Fingerprinting error", "bad-input"],
    // Codes not in AudD's docs: classified by message, so a "limit" message means quota.
    [902, "The request limit for this token was reached", "quota"],
    [999, "Something new happened", "unavailable"],
  ])("maps error #%i to %s", async (code, message, reason) => {
    const body = JSON.stringify({ status: "error", error: { error_code: code, error_message: message } });
    expect(await recognise(ctx(json(body)))).toMatchObject({ kind: "error", reason });
  });

  it("maps HTTP 429 to rate-limited with Retry-After", async () => {
    const r = await recognise(ctx(() => new Response("slow down", { status: 429, headers: { "retry-after": "30" } })));
    expect(r).toEqual({ kind: "error", reason: "rate-limited", message: expect.stringContaining("429") as string, retryAfterSec: 30 });
  });

  it.each([500, 502, 503])("maps HTTP %i to transient", async (status) => {
    expect(await recognise(ctx(() => new Response("oops", { status })))).toMatchObject({ kind: "error", reason: "transient" });
  });

  it("maps a non-JSON or unexpected body to unavailable", async () => {
    expect(await recognise(ctx(json("<html>")))).toMatchObject({ kind: "error", reason: "unavailable" });
    expect(await recognise(ctx(json('{"status":"weird"}')))).toMatchObject({ kind: "error", reason: "unavailable" });
  });

  it("maps a network failure to transient", async () => {
    expect(await recognise(ctx(() => Promise.reject(new TypeError("fetch failed"))))).toMatchObject({ kind: "error", reason: "transient" });
  });

  it("rejects a clip in the wrong format without calling the API", async () => {
    const sent: Sent[] = [];
    const instance = await provider.create(ctx(json(fixture("no-match")), sent));
    const r = await instance.recognise({ ...clip, sampleRate: 16000 }, { signal });
    expect(r).toMatchObject({ kind: "error", reason: "bad-input" });
    expect(sent).toHaveLength(0);
  });

  it("reports a missing token as an auth error", async () => {
    expect(await recognise(ctx(json(fixture("no-match")), [], {}))).toMatchObject({ kind: "error", reason: "auth" });
  });
});

describe("helpers", () => {
  it.each([["00:31", 31], ["02:32", 152], ["01:02:05", 3725], ["7", undefined], ["", undefined], ["aa:bb", undefined]])(
    "parseTimecode(%j) = %j", (input, expected) => { expect(parseTimecode(input)).toBe(expected); });

  it("encodes a little-endian PCM WAV header", () => {
    const wav = encodeWav(new Int16Array([1, -1]), 44100, 2);
    const v = new DataView(wav.buffer);
    expect(new TextDecoder().decode(wav.slice(8, 12))).toBe("WAVE");
    expect(v.getUint32(4, true)).toBe(36 + 4);
    expect(v.getUint16(22, true)).toBe(2);
    expect(v.getUint32(24, true)).toBe(44100);
    expect(v.getUint32(28, true)).toBe(44100 * 4);
    expect(v.getUint16(34, true)).toBe(16);
    expect(v.getUint32(40, true)).toBe(4);
    expect(v.getInt16(44, true)).toBe(1);
    expect(v.getInt16(46, true)).toBe(-1);
  });
});

describe("findArtwork", () => {
  const track = { artist: "A", title: "T", links: [{ label: "song.link", url: "https://lis.tn/DearSpring" }] };
  const find = (t: object, respond: () => Response, asked: string[] = []) =>
    provider.findArtwork?.({ ...track, ...t }, {
      signal,
      fetch: (input) => { asked.push(input instanceof Request ? input.url : input.toString()); return Promise.resolve(respond()); },
    });
  const image = (bytes: Uint8Array<ArrayBuffer>, type = "image/jpeg") => () => new Response(bytes, { headers: { "content-type": type } });

  it("uses the song page's picture, without a recognition request", async () => {
    const asked: string[] = [];
    expect(await find({}, image(new Uint8Array([1, 2, 3])), asked)).toBe("https://lis.tn/DearSpring?thumb");
    expect(asked).toEqual(["https://lis.tn/DearSpring?thumb"]);
  });

  it("recognises the grey placeholder as no cover", async () => {
    const placeholder = new TextEncoder().encode("grey picture");
    PLACEHOLDERS.add(createHash("sha256").update(placeholder).digest("hex"));
    expect(await find({}, image(placeholder))).toBeUndefined();
  });

  it("has nothing without a song page, or when the page has no picture", async () => {
    const asked: string[] = [];
    expect(await find({ links: [{ label: "song.link", url: "https://evil.example/x" }] }, image(new Uint8Array([1])), asked)).toBeUndefined();
    expect(await find({ links: undefined }, image(new Uint8Array([1])), asked)).toBeUndefined();
    expect(asked).toEqual([]);
    expect(await find({}, image(new Uint8Array([1]), "text/html"))).toBeUndefined();
    expect(await find({}, () => new Response("", { status: 404 }))).toBeUndefined();
  });

  it("reports an outage as an error, so it is tried again", async () => {
    await expect(find({}, () => new Response("", { status: 503 }))).rejects.toThrow(/503/);
  });
});
