/**
 * Recognition through AudD's standard endpoint (https://docs.audd.io): one request per clip.
 * Response handling follows the documented shapes: `status: "success"` with `result: null` is a
 * normal "no match"; errors carry `error.error_code` and `error.error_message`.
 */
import { createHash } from "node:crypto";
import {
  PROVIDER_API_VERSION,
  defineProvider,
  type AudioClip,
  type ProviderContext,
  type RecognisedTrack,
  type RecognitionResult,
} from "@stream-scrobbler/provider-api";

const ENDPOINT = "https://api.audd.io/";
const SAMPLE_RATE = 44100;

/** "MM:SS" or "HH:MM:SS" → seconds; undefined if it isn't one of those. */
export function parseTimecode(timecode: string): number | undefined {
  if (!/^\d{1,2}(:\d{2}){1,2}$/.test(timecode)) return undefined;
  return timecode.split(":").reduce((total, part) => total * 60 + Number(part), 0);
}

/** 16-bit PCM WAV, little-endian, in memory. */
export function encodeWav(pcm: Int16Array, sampleRate: number, channels: number): Uint8Array<ArrayBuffer> {
  const dataBytes = pcm.length * 2;
  const out = new Uint8Array(44 + dataBytes);
  const v = new DataView(out.buffer);
  const ascii = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(offset + i, s.charCodeAt(i));
  };
  ascii(0, "RIFF");
  v.setUint32(4, 36 + dataBytes, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, channels, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * channels * 2, true);
  v.setUint16(32, channels * 2, true);
  v.setUint16(34, 16, true);
  ascii(36, "data");
  v.setUint32(40, dataBytes, true);
  for (let i = 0; i < pcm.length; i++) v.setInt16(44 + i * 2, pcm[i] ?? 0, true);
  return out;
}

type Json = Record<string, unknown>;
const isObj = (x: unknown): x is Json => typeof x === "object" && x !== null && !Array.isArray(x);
const str = (x: unknown): string | undefined => (typeof x === "string" && x.trim() !== "" ? x.trim() : undefined);
const num = (x: unknown): number | undefined => (typeof x === "number" && Number.isFinite(x) && x > 0 ? x : undefined);

/** The cover in the Apple Music or Spotify details, at a size fit for a list. */
function cover(apple: Json | undefined, spotify: Json | undefined): string | undefined {
  const template = isObj(apple?.artwork) ? str(apple.artwork.url) : undefined;
  if (template !== undefined) return template.replace("{w}", "200").replace("{h}", "200");
  const images = isObj(spotify?.album) && Array.isArray(spotify.album.images) ? spotify.album.images.filter(isObj) : [];
  const bySize = images.filter((i) => str(i.url) !== undefined).sort((a, b) => (num(a.width) ?? 0) - (num(b.width) ?? 0));
  return str((bySize.find((i) => (num(i.width) ?? 0) >= 200) ?? bySize.at(-1))?.url);
}

/** SHA-256 of pictures AudD's song pages show when there is no cover. */
export const PLACEHOLDERS = new Set(["1de380e4986f00b2141fbdc276c50dd84c783b3ba9f09ab79076370234dd9937"]);

/** The picture of the song's page on lis.tn, which every match links to. Not a recognition request. */
async function findArtwork(track: RecognisedTrack, opts: { readonly fetch: typeof fetch; readonly signal: AbortSignal }): Promise<string | undefined> {
  const page = track.links?.map((l) => l.url).find((u) => /^https:\/\/lis\.tn\/[\w-]+$/.test(u));
  if (page === undefined) return undefined;
  const url = `${page}?thumb`;
  const res = await opts.fetch(url, { signal: opts.signal });
  if (res.status === 429 || res.status >= 500) throw new Error(`lis.tn returned HTTP ${String(res.status)}`);
  if (!res.ok || res.headers.get("content-type")?.startsWith("image/") !== true) return undefined;
  const hash = createHash("sha256").update(new Uint8Array(await res.arrayBuffer())).digest("hex");
  return PLACEHOLDERS.has(hash) ? undefined : url;
}

function mapTrack(r: Json): RecognisedTrack | undefined {
  const artist = str(r.artist);
  const title = str(r.title);
  if (artist === undefined || title === undefined) return undefined;
  const apple = isObj(r.apple_music) ? r.apple_music : undefined;
  const spotify = isObj(r.spotify) ? r.spotify : undefined;
  const durationMs = num(apple?.durationInMillis) ?? num(spotify?.duration_ms);
  const year = /^(\d{4})/.exec(str(r.release_date) ?? "")?.[1];
  const timecode = str(r.timecode);
  const songOffsetSec = timecode === undefined ? undefined : parseTimecode(timecode);
  const isrc = str(apple?.isrc) ?? (isObj(spotify?.external_ids) ? str(spotify.external_ids.isrc) : undefined);
  const links = [
    { label: "song.link", url: str(r.song_link) },
    { label: "Apple Music", url: str(apple?.url) },
    { label: "Spotify", url: isObj(spotify?.external_urls) ? str(spotify.external_urls.spotify) : undefined },
  ].flatMap((l) => (l.url === undefined ? [] : [{ label: l.label, url: l.url }]));
  const album = str(r.album);
  const artworkUrl = cover(apple, spotify);
  return {
    artist,
    title,
    ...(album !== undefined && { album }),
    ...(year !== undefined && { releaseYear: Number(year) }),
    ...(songOffsetSec !== undefined && { songOffsetSec }),
    ...(durationMs !== undefined && { durationSec: durationMs / 1000 }),
    ...(isrc !== undefined && { isrc }),
    ...(artworkUrl !== undefined && { artworkUrl }),
    ...(links.length > 0 && { links }),
  };
}

/** Documented codes are mapped exactly; others are classified by their message. */
function mapError(code: number | undefined, message: string): RecognitionResult {
  const text = `AudD error${code === undefined ? "" : ` #${String(code)}`}: ${message}`;
  switch (code) {
    case 900:
    case 901:
      return { kind: "error", reason: "auth", message: text };
    case 300:
    case 400:
    case 500:
    case 600:
    case 700:
      return { kind: "error", reason: "bad-input", message: text };
  }
  if (/limit|quota|exceeded|subscription|payment|balance/i.test(message)) return { kind: "error", reason: "quota", message: text };
  if (/token/i.test(message)) return { kind: "error", reason: "auth", message: text };
  return { kind: "error", reason: "unavailable", message: text };
}

function retryAfter(res: Response): number | undefined {
  const v = Number(res.headers.get("retry-after"));
  return Number.isFinite(v) && v > 0 ? v : undefined;
}

async function recognise(ctx: ProviderContext, clip: AudioClip, signal: AbortSignal): Promise<RecognitionResult> {
  const token = ctx.settings.apiToken;
  if (typeof token !== "string" || token === "") return { kind: "error", reason: "auth", message: "no AudD API token is set" };
  if (clip.sampleRate !== SAMPLE_RATE || clip.channels !== 1) {
    return { kind: "error", reason: "bad-input", message: `expected ${String(SAMPLE_RATE)} Hz mono, got ${String(clip.sampleRate)} Hz × ${String(clip.channels)}` };
  }

  const form = new FormData();
  form.set("api_token", token);
  form.set("return", "apple_music,spotify");
  form.set("file", new Blob([encodeWav(clip.pcm, clip.sampleRate, clip.channels)], { type: "audio/wav" }), "clip.wav");

  let res: Response;
  try {
    res = await ctx.fetch(ENDPOINT, { method: "POST", body: form, signal });
  } catch (e) {
    if (signal.aborted) throw e;
    return { kind: "error", reason: "transient", message: `could not reach AudD: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (res.status === 429) {
    const after = retryAfter(res);
    return { kind: "error", reason: "rate-limited", message: "AudD returned HTTP 429", ...(after !== undefined && { retryAfterSec: after }) };
  }
  if (res.status >= 500) return { kind: "error", reason: "transient", message: `AudD returned HTTP ${String(res.status)}` };

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return { kind: "error", reason: "unavailable", message: `AudD returned HTTP ${String(res.status)} with a body that is not JSON` };
  }
  if (!isObj(body)) return { kind: "error", reason: "unavailable", message: "unexpected AudD response" };
  if (body.status === "error") {
    const err = isObj(body.error) ? body.error : {};
    const code = typeof err.error_code === "number" ? err.error_code : undefined;
    return mapError(code, str(err.error_message) ?? "unknown error");
  }
  if (body.status !== "success") return { kind: "error", reason: "unavailable", message: `unexpected AudD status ${JSON.stringify(body.status)}` };
  if (body.result === null || body.result === undefined) return { kind: "no-match" };
  if (!isObj(body.result)) return { kind: "error", reason: "unavailable", message: "unexpected AudD result" };
  const track = mapTrack(body.result);
  return track ? { kind: "match", track } : { kind: "no-match" };
}

export default defineProvider({
  manifest: {
    id: "audd",
    name: "AudD",
    version: "1.1.0",
    apiVersion: PROVIDER_API_VERSION,
    description:
      "Recognises songs with AudD's music recognition API. Needs an AudD API token. Every clip is one request: after the free trial, requests are billed by AudD, so set a daily cap.",
    homepage: "https://audd.io",
    official: true,
    audio: { sampleRate: SAMPLE_RATE, channels: 1, clipLengthSec: { min: 5, max: 12, default: 10 } },
    limits: { minIntervalSec: 15, billing: "per-request" },
    settings: [
      { key: "apiToken", label: "API token", description: "From dashboard.audd.io", required: true, type: "secret" },
    ],
    capabilities: { songOffset: true, duration: true },
  },
  findArtwork,
  create(ctx) {
    return Promise.resolve({ recognise: (clip, { signal }) => recognise(ctx, clip, signal) });
  },
});
