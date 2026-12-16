/**
 * Minimal Twitch Helix client (https://dev.twitch.tv/docs/api/reference): app access token from
 * the client credentials grant, Get Streams and Get Videos. Respects the Ratelimit-* headers:
 * after a 429, or when the bucket is empty, calls are refused until Ratelimit-Reset.
 */
import { z } from "zod";
import { parseTwitchDuration } from "../../core/stream-timing.js";

export type HelixErrorKind = "auth" | "rate-limited" | "unavailable" | "unexpected";

export class HelixError extends Error {
  constructor(
    readonly kind: HelixErrorKind,
    message: string,
    readonly retryAt?: number,
  ) {
    super(message);
    this.name = "HelixError";
  }
}

export interface LiveStream {
  readonly id: string;
  readonly userId: string;
  readonly login: string;
  /** UTC ms. */
  readonly startedAt: number;
}

export interface Archive {
  readonly id: string;
  readonly durationSec: number | undefined;
  /** Always null with an app access token (Helix docs). */
  readonly mutedSegments: readonly { readonly offset: number; readonly duration: number }[] | null;
}

const tokenSchema = z.object({ access_token: z.string().min(1), expires_in: z.number().positive() });
const streamsSchema = z.object({
  data: z.array(z.looseObject({ id: z.string(), user_id: z.string(), user_login: z.string(), started_at: z.iso.datetime() })),
});
const videosSchema = z.object({
  data: z.array(
    z.looseObject({
      id: z.string(),
      stream_id: z.string().nullable(),
      duration: z.string(),
      muted_segments: z.array(z.object({ offset: z.number(), duration: z.number() })).nullable(),
    }),
  ),
});

/** Renew the token this long before it expires. */
const TOKEN_MARGIN_MS = 60_000;

export interface HelixOptions {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly fetch: typeof fetch;
  readonly now?: () => number;
}

export class HelixClient {
  private token: { value: string; expiresAt: number } | undefined;
  private blockedUntil = 0;
  private readonly now: () => number;

  constructor(private readonly options: HelixOptions) {
    this.now = options.now ?? Date.now;
  }

  /** Ask Twitch for a token, to see whether it accepts the keys. Throws an "auth" HelixError if not. */
  async checkCredentials(): Promise<void> {
    await this.getToken(true);
  }

  async getStream(login: string): Promise<LiveStream | null> {
    const body = await this.get("streams", { user_login: login.toLowerCase() });
    const parsed = streamsSchema.safeParse(body);
    if (!parsed.success) throw new HelixError("unexpected", `unexpected Get Streams response: ${parsed.error.message}`);
    const s = parsed.data.data[0];
    return s ? { id: s.id, userId: s.user_id, login: s.user_login, startedAt: Date.parse(s.started_at) } : null;
  }

  /** The archive (VOD) of stream `streamId`, among the channel's 20 most recent archives. */
  async findArchive(userId: string, streamId: string): Promise<Archive | null> {
    const body = await this.get("videos", { user_id: userId, type: "archive", first: "20" });
    const parsed = videosSchema.safeParse(body);
    if (!parsed.success) throw new HelixError("unexpected", `unexpected Get Videos response: ${parsed.error.message}`);
    const v = parsed.data.data.find((video) => video.stream_id === streamId);
    return v ? { id: v.id, durationSec: parseTwitchDuration(v.duration), mutedSegments: v.muted_segments } : null;
  }

  private async get(path: string, query: Record<string, string>): Promise<unknown> {
    const url = new URL(`https://api.twitch.tv/helix/${path}`);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    for (let attempt = 0; ; attempt++) {
      if (this.now() < this.blockedUntil) {
        throw new HelixError("rate-limited", "Twitch rate limit reached", this.blockedUntil);
      }
      const token = await this.getToken(attempt > 0);
      const res = await this.send(url.toString(), {
        headers: { authorization: `Bearer ${token}`, "client-id": this.options.clientId },
      });
      this.noteRateLimit(res);
      if (res.status === 401 && attempt === 0) continue;
      if (res.status === 401 || res.status === 403) throw new HelixError("auth", `Twitch refused the app token (HTTP ${String(res.status)})`);
      if (res.status === 429) throw new HelixError("rate-limited", "Twitch rate limit reached", this.blockedUntil || this.now() + 60_000);
      if (!res.ok) throw new HelixError("unavailable", `Twitch returned HTTP ${String(res.status)}`);
      return res.json().catch(() => {
        throw new HelixError("unexpected", "Twitch returned a body that is not JSON");
      });
    }
  }

  private noteRateLimit(res: Response): void {
    const remaining = Number(res.headers.get("ratelimit-remaining") ?? NaN);
    const reset = Number(res.headers.get("ratelimit-reset") ?? NaN);
    if (Number.isFinite(reset) && (res.status === 429 || remaining === 0)) this.blockedUntil = reset * 1000;
  }

  private async getToken(forceNew: boolean): Promise<string> {
    if (!forceNew && this.token && this.now() < this.token.expiresAt - TOKEN_MARGIN_MS) return this.token.value;
    const res = await this.send("https://id.twitch.tv/oauth2/token", {
      method: "POST",
      body: new URLSearchParams({ client_id: this.options.clientId, client_secret: this.options.clientSecret, grant_type: "client_credentials" }),
    });
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      throw new HelixError("auth", "Twitch rejected the client id or secret: check the Twitch keys");
    }
    if (!res.ok) throw new HelixError("unavailable", `Twitch token endpoint returned HTTP ${String(res.status)}`);
    const parsed = tokenSchema.safeParse(await res.json().catch(() => undefined));
    if (!parsed.success) throw new HelixError("unexpected", "unexpected Twitch token response");
    this.token = { value: parsed.data.access_token, expiresAt: this.now() + parsed.data.expires_in * 1000 };
    return this.token.value;
  }

  private async send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.options.fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
    } catch (e) {
      throw new HelixError("unavailable", `could not reach Twitch: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
