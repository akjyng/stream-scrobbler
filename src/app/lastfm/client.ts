/**
 * Minimal Last.fm client (SPEC §6): web auth URL, auth.getSession and track.scrobble.
 * Every call is a signed POST to the HTTPS API root, asking for JSON.
 */
import { z } from "zod";
import { apiSig, parseScrobbleResponse, scrobbleParams, type ScrobbleItem, type ScrobbleOutcome } from "../../core/lastfm.js";

const API_ROOT = "https://ws.audioscrobbler.com/2.0/";
const AUTH_URL = "https://www.last.fm/api/auth/";
const TIMEOUT_MS = 15_000;

/**
 * - session: the session key or auth token is invalid/expired/unauthorised → reconnect.
 * - transient / rate-limited: try again later with back-off.
 * - config: the API key/secret are wrong or suspended → fix .env.
 * - rejected: the request itself was refused (e.g. invalid parameters) → mark the entry failed.
 */
export type LastfmErrorKind = "session" | "transient" | "rate-limited" | "config" | "rejected";

export class LastfmError extends Error {
  constructor(
    readonly kind: LastfmErrorKind,
    message: string,
    readonly code?: number,
  ) {
    super(message);
    this.name = "LastfmError";
  }
}

function kindOf(code: number): LastfmErrorKind {
  if ([4, 9, 14, 15, 17].includes(code)) return "session";
  if ([8, 11, 16].includes(code)) return "transient";
  if (code === 29) return "rate-limited";
  if ([10, 13, 26].includes(code)) return "config";
  return "rejected";
}

const errorSchema = z.looseObject({ error: z.coerce.number(), message: z.string().optional() });
const sessionSchema = z.looseObject({ session: z.looseObject({ name: z.string(), key: z.string().min(1) }) });

export interface LastfmOptions {
  readonly apiKey: string;
  readonly sharedSecret: string;
  readonly fetch: typeof fetch;
}

export class LastfmClient {
  constructor(private readonly opts: LastfmOptions) {}

  /** Where to send the user to approve access; Last.fm redirects to `callbackUrl` with `token`. */
  authUrl(callbackUrl: string): string {
    const url = new URL(AUTH_URL);
    url.searchParams.set("api_key", this.opts.apiKey);
    url.searchParams.set("cb", callbackUrl);
    return url.toString();
  }

  async getSession(token: string): Promise<{ name: string; key: string }> {
    const body = await this.call({ method: "auth.getSession", token });
    const parsed = sessionSchema.safeParse(body);
    if (!parsed.success) throw new LastfmError("transient", "Last.fm sent an unexpected auth.getSession response");
    return { name: parsed.data.session.name, key: parsed.data.session.key };
  }

  /**
   * Check the API key and shared secret with a signed auth.getToken call (no side effects:
   * the token is discarded). Throws a LastfmError of kind "config" if they're wrong.
   */
  async checkCredentials(): Promise<void> {
    const body = await this.call({ method: "auth.getToken" });
    if (!z.looseObject({ token: z.string().min(1) }).safeParse(body).success) {
      throw new LastfmError("transient", "Last.fm sent an unexpected auth.getToken response");
    }
  }

  /** Scrobble up to 50 items (see scrobbleBatches). */
  async scrobble(sessionKey: string, items: readonly ScrobbleItem[]): Promise<ScrobbleOutcome[]> {
    const body = await this.call({ method: "track.scrobble", sk: sessionKey, ...scrobbleParams(items) });
    return parseScrobbleResponse(body, items);
  }

  private async call(params: Record<string, string>): Promise<unknown> {
    const signed: Record<string, string> = { ...params, api_key: this.opts.apiKey };
    signed.api_sig = apiSig(signed, this.opts.sharedSecret);
    signed.format = "json";
    let res: Response;
    try {
      res = await this.opts.fetch(API_ROOT, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(signed).toString(),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      throw new LastfmError("transient", `Last.fm unreachable: ${e instanceof Error ? e.message : String(e)}`);
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new LastfmError("transient", `Last.fm sent a non-JSON response (HTTP ${String(res.status)})`);
    }
    const err = errorSchema.safeParse(body);
    if (err.success) {
      const code = err.data.error;
      throw new LastfmError(kindOf(code), `Last.fm error ${String(code)}: ${err.data.message ?? "no message"}`, code);
    }
    if (!res.ok) throw new LastfmError(res.status >= 500 || res.status === 429 ? "transient" : "rejected", `Last.fm HTTP ${String(res.status)}`);
    return body;
  }
}
