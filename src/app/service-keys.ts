/**
 * The app's own API keys for Last.fm and Twitch. They come from the environment (`.env`) or from
 * the settings page, which stores them in the database; the environment wins, as it does for
 * provider settings. Saved keys are checked with the service first, and never sent back.
 */
import type { Repository } from "./db/repository.js";
import type { Env } from "./providers/settings.js";

export const KEY_SERVICES = ["lastfm", "twitch"] as const;
export type KeyService = (typeof KEY_SERVICES)[number];

/** Last.fm: API key and shared secret. Twitch: client id and client secret. */
export interface KeyPair {
  readonly id: string;
  readonly secret: string;
}

export interface KeyStatus {
  readonly source: "env" | "stored" | "unset";
}

export type KeyCheck = "ok" | "refused" | "unreachable";
export type KeyUpdate = { readonly ok: true; readonly note?: string } | { readonly ok: false; readonly error: string };

/** The first name that is set counts. Last.fm's account page says "Shared secret", others "API secret". */
const ENV_NAMES: Record<KeyService, { readonly id: string; readonly secret: readonly string[] }> = {
  lastfm: { id: "LASTFM_API_KEY", secret: ["LASTFM_SHARED_SECRET", "LASTFM_API_SECRET"] },
  twitch: { id: "TWITCH_CLIENT_ID", secret: ["TWITCH_CLIENT_SECRET"] },
};
const NAMES: Record<KeyService, string> = { lastfm: "Last.fm", twitch: "Twitch" };

export interface ServiceKeysOptions {
  readonly env: Env;
  readonly repo: Pick<Repository, "getKv" | "setKv">;
  /** Ask the service whether it accepts these keys. */
  readonly check: (service: KeyService, keys: KeyPair) => Promise<KeyCheck>;
  readonly onChange: (service: KeyService, before: KeyPair | undefined, after: KeyPair | undefined) => void;
}

export class ServiceKeys {
  constructor(private readonly opts: ServiceKeysOptions) {}

  get(service: KeyService): KeyPair | undefined {
    return this.fromEnv(service) ?? this.stored(service);
  }

  status(service: KeyService): KeyStatus {
    return { source: this.fromEnv(service) ? "env" : this.stored(service) ? "stored" : "unset" };
  }

  async save(service: KeyService, keys: KeyPair): Promise<KeyUpdate> {
    if (this.fromEnv(service)) return { ok: false, error: lockedByEnv(service) };
    const checked = await this.opts.check(service, keys);
    if (checked === "refused") return { ok: false, error: `${NAMES[service]} doesn't accept these keys. Check that both were copied completely.` };
    this.store(service, keys);
    return checked === "ok" ? { ok: true } : { ok: true, note: `Saved, but ${NAMES[service]} couldn't be reached to check them.` };
  }

  clear(service: KeyService): KeyUpdate {
    if (this.fromEnv(service)) return { ok: false, error: lockedByEnv(service) };
    this.store(service, undefined);
    return { ok: true };
  }

  private store(service: KeyService, keys: KeyPair | undefined): void {
    const before = this.stored(service);
    this.opts.repo.setKv(`keys.${service}`, keys ? JSON.stringify({ id: keys.id, secret: keys.secret }) : "");
    this.opts.onChange(service, before, keys);
  }

  /** Unset, empty or still a placeholder ("your-…") means not configured. */
  private fromEnv(service: KeyService): KeyPair | undefined {
    const names = ENV_NAMES[service];
    const id = this.opts.env[names.id]?.trim() ?? "";
    const secret = names.secret.map((n) => this.opts.env[n]).find((v) => v !== undefined)?.trim() ?? "";
    return [id, secret].every((v) => v !== "" && !v.startsWith("your-")) ? { id, secret } : undefined;
  }

  private stored(service: KeyService): KeyPair | undefined {
    const raw = this.opts.repo.getKv(`keys.${service}`);
    if (raw === undefined || raw === "") return undefined;
    try {
      const k = JSON.parse(raw) as { id?: unknown; secret?: unknown };
      return typeof k.id === "string" && typeof k.secret === "string" ? { id: k.id, secret: k.secret } : undefined;
    } catch {
      return undefined;
    }
  }
}

function lockedByEnv(service: KeyService): string {
  return `The ${NAMES[service]} keys are set in the .env file, which is used instead of keys saved here. Change them there and restart.`;
}
