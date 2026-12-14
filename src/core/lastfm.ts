/**
 * Pure Last.fm rules (SPEC §6): request signing, scrobble parameters and batching, the
 * accepted timestamp window, and reading track.scrobble's per-track results.
 */
import { createHash } from "node:crypto";

/** Last.fm accepts at most this many scrobbles per track.scrobble call. */
export const LASTFM_BATCH_SIZE = 50;
/** Last.fm ignores scrobbles older than about two weeks (community-reported; not in reachable docs). */
export const MAX_SCROBBLE_AGE_SEC = 14 * 24 * 3600;
/** Small allowance for clock differences before a start counts as "in the future". */
const FUTURE_SLACK_SEC = 120;

/** `api_sig`: md5 of the sorted name+value pairs (excluding format and callback) plus the secret, UTF-8, hex. */
export function apiSig(params: Readonly<Record<string, string>>, secret: string): string {
  const text = Object.keys(params)
    .filter((k) => k !== "format" && k !== "callback")
    .sort()
    .map((k) => `${k}${params[k] ?? ""}`)
    .join("");
  return createHash("md5").update(text + secret, "utf8").digest("hex");
}

/** Why Last.fm would ignore this start time, or undefined if it's within the accepted window. */
export function timestampProblem(startedAtMs: number, nowMs: number): string | undefined {
  const age = (nowMs - startedAtMs) / 1000;
  if (age > MAX_SCROBBLE_AGE_SEC) return "started more than 14 days ago; Last.fm ignores scrobbles older than 14 days";
  if (age < -FUTURE_SLACK_SEC) return "start time is in the future";
  return undefined;
}

export interface ScrobbleItem {
  readonly id: string;
  readonly artist: string;
  readonly title: string;
  readonly album?: string;
  readonly durationSec?: number;
  /** Estimated start of the track, UTC ms. The scrobble timestamp is this, never the detection time. */
  readonly startedAt: number;
}

export function scrobbleParams(items: readonly ScrobbleItem[]): Record<string, string> {
  const params: Record<string, string> = {};
  items.forEach((it, i) => {
    params[`artist[${String(i)}]`] = it.artist;
    params[`track[${String(i)}]`] = it.title;
    params[`timestamp[${String(i)}]`] = String(Math.floor(it.startedAt / 1000));
    if (it.album !== undefined && it.album !== "") params[`album[${String(i)}]`] = it.album;
    if (it.durationSec !== undefined) params[`duration[${String(i)}]`] = String(Math.round(it.durationSec));
  });
  return params;
}

export function scrobbleBatches<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += LASTFM_BATCH_SIZE) out.push(items.slice(i, i + LASTFM_BATCH_SIZE));
  return out;
}

export type ScrobbleOutcome =
  | { readonly id: string; readonly outcome: "accepted" }
  | { readonly id: string; readonly outcome: "ignored"; readonly code: number; readonly reason: string; readonly retry: boolean }
  /** The response couldn't be matched to this item: don't assume it was or wasn't scrobbled. */
  | { readonly id: string; readonly outcome: "unknown" };

const IGNORED: Record<number, string> = {
  1: "artist was filtered",
  2: "track was filtered",
  3: "start time too far in the past",
  4: "start time too far in the future",
  5: "daily scrobble limit reached",
};

function record(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

/**
 * Per-item outcome of a track.scrobble JSON response. Results are matched to items by
 * position (Last.fm returns them in request order); any doubt gives "unknown".
 */
export function parseScrobbleResponse(body: unknown, items: readonly ScrobbleItem[]): ScrobbleOutcome[] {
  const unknown = () => items.map((it): ScrobbleOutcome => ({ id: it.id, outcome: "unknown" }));
  const raw = record(record(body)?.scrobbles)?.scrobble;
  const list = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
  if (list.length !== items.length) return unknown();
  return items.map((it, i): ScrobbleOutcome => {
    const msg = record(record(list[i])?.ignoredMessage);
    const code = Number(msg?.code ?? Number.NaN);
    if (!Number.isInteger(code)) return { id: it.id, outcome: "unknown" };
    if (code === 0) return { id: it.id, outcome: "accepted" };
    const text = typeof msg?.["#text"] === "string" ? msg["#text"].trim() : "";
    const what = IGNORED[code] ?? `code ${String(code)}`;
    return { id: it.id, outcome: "ignored", code, reason: `Last.fm ignored it: ${what}${text === "" ? "" : ` (${text})`}`, retry: code === 5 };
  });
}
