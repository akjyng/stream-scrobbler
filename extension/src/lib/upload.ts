/** Building clip uploads and deciding what to do with the app's answer (no DOM APIs). */

export interface PcmClip {
  readonly pcm: Int16Array;
  readonly sampleRate: number;
  readonly channels: 1 | 2;
  readonly capturedAt: number;
}

export function buildClipRequest(options: {
  readonly appUrl: string;
  readonly token: string;
  readonly clip: PcmClip;
  readonly channel?: string;
}): { url: string; init: { method: "POST"; headers: Record<string, string>; body: ArrayBuffer } } {
  const { clip } = options;
  const body = new ArrayBuffer(clip.pcm.length * 2);
  const view = new DataView(body);
  for (let i = 0; i < clip.pcm.length; i++) view.setInt16(i * 2, clip.pcm[i] ?? 0, true);
  return {
    url: new URL("/api/clips", options.appUrl).toString(),
    init: {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        "x-scrobbler-token": options.token,
        "x-captured-at": String(clip.capturedAt),
        "x-sample-rate": String(clip.sampleRate),
        "x-channels": String(clip.channels),
        ...(options.channel !== undefined && { "x-channel": options.channel }),
      },
      body,
    },
  };
}

export type ClipVerdict =
  | { readonly kind: "ok"; readonly outcome: "match" | "no-match" | "error"; readonly label?: string }
  /** The app skipped the clip (paused, no provider, limit): wait before the next one. */
  | { readonly kind: "wait"; readonly until: number | undefined; readonly detail: string }
  /** Something went wrong that may pass: back off. */
  | { readonly kind: "retry"; readonly detail: string }
  /** Can't continue without the user (wrong token, origin refused). */
  | { readonly kind: "fatal"; readonly detail: string };

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null;
const str = (x: unknown): string | undefined => (typeof x === "string" ? x : undefined);

export function interpretClipResponse(status: number, body: unknown): ClipVerdict {
  const error = isObj(body) ? str(body.error) : undefined;
  if (status === 401 || status === 403) return { kind: "fatal", detail: error ?? `HTTP ${String(status)}` };
  if (status !== 200 || !isObj(body)) return { kind: "retry", detail: `HTTP ${String(status)}${error === undefined ? "" : `: ${error}`}` };
  const detail = str(body.detail);
  switch (body.outcome) {
    case "match": {
      const play = isObj(body.play) ? body.play : undefined;
      const label = play ? `${str(play.artist) ?? "?"} – ${str(play.title) ?? "?"}${play.confirmed === true ? "" : " (unconfirmed)"}` : undefined;
      return { kind: "ok", outcome: "match", ...(label !== undefined && { label }) };
    }
    case "no-match":
      return { kind: "ok", outcome: "no-match" };
    case "error":
      return { kind: "ok", outcome: "error", ...(detail !== undefined && { label: detail }) };
    case "skipped":
      return { kind: "wait", until: typeof body.retryAt === "number" ? body.retryAt : undefined, detail: detail ?? "skipped" };
    default:
      return { kind: "retry", detail: "unexpected response from the app" };
  }
}

const MIN_WAIT_MS = 5_000;
const DEFAULT_WAIT_MS = 60_000;
const MAX_BACKOFF_MS = 300_000;

/** Delay before starting the next clip. The clip itself took `clipLengthSec`. */
export function nextCaptureDelayMs(
  verdict: ClipVerdict,
  ctx: { readonly intervalSec: number; readonly clipLengthSec: number; readonly now: number; readonly failures: number },
): number {
  switch (verdict.kind) {
    case "ok":
      return Math.max(0, (ctx.intervalSec - ctx.clipLengthSec) * 1000);
    case "wait":
      return verdict.until === undefined ? DEFAULT_WAIT_MS : Math.max(MIN_WAIT_MS, verdict.until - ctx.now);
    case "retry":
    case "fatal":
      return Math.min(MAX_BACKOFF_MS, ctx.intervalSec * 1000 * 2 ** Math.max(0, ctx.failures - 1));
  }
}
