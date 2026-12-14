/** Process configuration from environment variables (SPEC §10). Fails fast with readable messages. */
import { join } from "node:path";
import { z } from "zod";
import type { Env } from "./providers/settings.js";

export interface AppConfig {
  readonly port: number;
  readonly dataDir: string;
  readonly dbPath: string;
  /**
   * Extension allowed to call the API: a Chrome extension id, or a Firefox internal UUID (from
   * about:debugging). When unset, any Chrome or Firefox extension origin is allowed.
   */
  readonly extensionId: string | undefined;
}

const CHROME_ID = /^[a-p]{32}$/;
const FIREFOX_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const schema = z.object({
  SCROBBLER_PORT: z.coerce.number().int().min(0).max(65535).default(8790),
  SCROBBLER_DATA_DIR: z.string().min(1).default("data"),
  SCROBBLER_DB_PATH: z.string().min(1).optional(),
  SCROBBLER_EXTENSION_ID: z
    .string()
    .transform((v) => (FIREFOX_UUID.test(v.toLowerCase()) ? v.toLowerCase() : v))
    .refine((v) => CHROME_ID.test(v) || FIREFOX_UUID.test(v), "must be a Chrome extension id (32 letters a–p) or a Firefox extension UUID")
    .optional(),
});

export function loadConfig(env: Env): AppConfig {
  const parsed = schema.safeParse(Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== "")));
  if (!parsed.success) {
    throw new Error(`invalid configuration: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  }
  const e = parsed.data;
  return {
    port: e.SCROBBLER_PORT,
    dataDir: e.SCROBBLER_DATA_DIR,
    dbPath: e.SCROBBLER_DB_PATH ?? join(e.SCROBBLER_DATA_DIR, "scrobbler.db"),
    extensionId: e.SCROBBLER_EXTENSION_ID,
  };
}

/** Allowed browser origins: the app's own pages on loopback, and the extension. */
export function originChecker(options: { readonly port: number; readonly extensionId: string | undefined }): (origin: string) => boolean {
  const own = new Set([`http://127.0.0.1:${String(options.port)}`, `http://localhost:${String(options.port)}`]);
  return (origin) => {
    if (own.has(origin)) return true;
    const m = /^(?:chrome-extension:\/\/([a-p]{32})|moz-extension:\/\/([0-9a-f-]{36}))$/.exec(origin);
    const id = m?.[1] ?? (m?.[2] !== undefined && FIREFOX_UUID.test(m[2]) ? m[2] : undefined);
    if (id === undefined) return false;
    return options.extensionId === undefined || id === options.extensionId;
  };
}
