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
  | { readonly kind: "ok"; readonly outcome: "match" | "no-match" | "error"; readonly label?: string; readonly nextAt?: number }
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
      return { kind: "ok", outcome: "match", ...(label !== undefined && { label }), ...(typeof body.nextClipAt === "number" && { nextAt: body.nextClipAt }) };
    }
    case "no-match":
      return { kind: "ok", outcome: "no-match", ...(body.stream === "offline" && { label: "channel appears offline" }) };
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
    case "ok": {
      const normal = Math.max(0, (ctx.intervalSec - ctx.clipLengthSec) * 1000);
      return verdict.nextAt === undefined ? normal : Math.min(MAX_BACKOFF_MS, Math.max(normal, verdict.nextAt - ctx.now));
    }
    case "wait":
      return verdict.until === undefined ? DEFAULT_WAIT_MS : Math.max(MIN_WAIT_MS, verdict.until - ctx.now);
    case "retry":
    case "fatal":
      return Math.min(MAX_BACKOFF_MS, ctx.intervalSec * 1000 * 2 ** Math.max(0, ctx.failures - 1));
  }
}

export interface CaptureConfig {
  readonly sampleRate: number;
  readonly channels: 1 | 2;
  readonly clipLengthSec: number;
  readonly captureIntervalSec: number;
}

function isCaptureConfig(x: unknown): x is CaptureConfig {
  if (!isObj(x)) return false;
  const pos = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > 0;
  return pos(x.sampleRate) && (x.channels === 1 || x.channels === 2) && pos(x.clipLengthSec) && pos(x.captureIntervalSec);
}

const UNREACHABLE = "can't reach the app: is it running?";

/** Ask the app what to capture. Anything other than a config comes back as a verdict. */
export async function fetchCaptureConfig(
  appUrl: string,
  token: string,
  fetchFn: typeof fetch,
  /** Given when listening started by itself: an offline channel then isn't recorded. */
  onlyIfLive?: string,
): Promise<CaptureConfig | ClipVerdict> {
  const url = new URL("/api/capture-config", appUrl);
  if (onlyIfLive !== undefined) url.searchParams.set("channel", onlyIfLive);
  let res: Response;
  try {
    res = await fetchFn(url.toString(), { headers: { "x-scrobbler-token": token } });
  } catch {
    return { kind: "retry", detail: UNREACHABLE };
  }
  if (res.status === 409) return { kind: "wait", until: undefined, detail: "no recognition provider is active in the app" };
  if (res.status === 401 || res.status === 403) return { kind: "fatal", detail: "the app refused the pairing token: check the extension options" };
  if (!res.ok) return { kind: "retry", detail: `capture config: HTTP ${String(res.status)}` };
  const body: unknown = await res.json().catch(() => undefined);
  if (onlyIfLive !== undefined && isObj(body) && body.live === false) return { kind: "wait", until: undefined, detail: `${onlyIfLive} is offline` };
  return isCaptureConfig(body) ? body : { kind: "retry", detail: "the app sent an unexpected capture config" };
}

export async function uploadClip(
  options: { readonly appUrl: string; readonly token: string; readonly clip: PcmClip; readonly channel?: string },
  fetchFn: typeof fetch,
): Promise<ClipVerdict> {
  const req = buildClipRequest(options);
  try {
    const res = await fetchFn(req.url, req.init);
    return interpretClipResponse(res.status, await res.json().catch(() => undefined));
  } catch {
    return { kind: "retry", detail: UNREACHABLE };
  }
}
