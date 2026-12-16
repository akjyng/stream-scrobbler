/** Typed calls to the local app's API, authenticated with the token the page was served with. */
import type { ProviderManifest, SettingValue } from "@stream-scrobbler/provider-api";
import type { RequestLimit } from "./lib/limit.js";
import type { SettingState } from "./lib/provider-form.js";

const token = document.querySelector<HTMLMetaElement>('meta[name="scrobbler-token"]')?.content ?? "";

export class ApiError extends Error {}

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  const res = await fetch(path, {
    method,
    headers: { "x-scrobbler-token": token, ...(body !== undefined && { "content-type": "application/json" }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  if (!res.ok) {
    const data: unknown = await res.json().catch(() => undefined);
    const msg = typeof data === "object" && data !== null && "error" in data ? String(data.error) : `HTTP ${String(res.status)}`;
    throw new ApiError(msg);
  }
  return res;
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await send(method, path, body);
  return (await res.json().catch(() => undefined)) as T;
}

export type VodInfo =
  | { status: "found"; videoId: string; timestampSec: number; url: string; note: string }
  | { status: "pending" | "none" };

export interface Play {
  id: string;
  providerId: string;
  channel: string | null;
  artist: string;
  title: string;
  album: string | null;
  durationSec: number | null;
  estimatedStart: number;
  startApproximate: boolean;
  detectedAt: number;
  playedSec: number;
  confirmations: number;
  confirmed: boolean;
  closed: boolean;
  reviewStatus: "pending" | "approved" | "scrobbled" | "rejected" | "failed";
  streamId: string | null;
  streamStartedAt: number | null;
  streamElapsedSec: number | null;
  vodOffsetAdjustSec: number;
  vod: VodInfo | null;
  edited: string[];
  detected: { artist: string; title: string; album: string | null; durationSec: number | null; estimatedStart: number };
  eligibility: { eligible: boolean; reason: string };
  deleted: boolean;
  reviewNote: string | null;
  scrobbledAt: number | null;
  artworkUrl?: string | null;
  /** Another play of the same song close by. */
  duplicate?: { id: string; estimatedStart: number; reviewStatus: Play["reviewStatus"] } | null;
}

export interface ScrobbleRun {
  at: number;
  sent: number;
  scrobbled: number;
  rejected: number;
  failed: number;
  waiting: number;
  skipped: { id: string; reason: string }[];
  error?: string;
}

export interface LastfmStatus {
  configured: boolean;
  connected: boolean;
  user: string | null;
  needsReconnect: boolean;
  blockedUntil: number | null;
  lastRun: ScrobbleRun | null;
}

export interface PlayEdit {
  artist?: string;
  title?: string;
  album?: string | null;
  durationSec?: number | null;
  estimatedStart?: number;
  vodOffsetAdjustSec?: number;
  revert?: string[];
}

export interface Status {
  provider: { active: string | null; state: string; pause?: { reason: string; message: string; until: number | null }; problems?: { key: string; message: string }[]; limit?: RequestLimit };
  captureConfig: { sampleRate: number; channels: number; clipLengthSec: number; captureIntervalSec: number } | null;
}

export interface ProviderInfo {
  packageName: string;
  status: "loaded" | "failed";
  source?: "provider-dir" | "bundled";
  id?: string;
  error?: string;
  manifest?: ProviderManifest;
  active: boolean;
  ready: boolean;
  settings?: Record<string, SettingState>;
  usage?: { today: number; total: number };
}

export type KeyService = "lastfm" | "twitch";
export type KeyStatuses = Record<KeyService, { source: "env" | "stored" | "unset" }>;

export interface AvailableProvider {
  package: string;
  name?: string;
  description?: string;
  installed: boolean;
}

/** Most plays shown at once. */
export const LIST_LIMIT = 500;

export type AppSettings = Record<string, number | boolean | Record<string, number>>;

export const api = {
  status: () => call<Status>("GET", "/api/status"),
  plays: (filter: string, search: string) => {
    const query = new URLSearchParams({ ...(filter !== "all" && { filter }), ...(search !== "" && { q: search }), limit: String(LIST_LIMIT) });
    return call<Play[]>("GET", `/api/plays?${query.toString()}`);
  },
  edit: (id: string, edit: PlayEdit) => call<Play>("PATCH", `/api/plays/${id}`, edit),
  remove: (id: string) => call<unknown>("DELETE", `/api/plays/${id}`),
  restore: (id: string) => call<Play>("POST", `/api/plays/${id}/restore`),
  approve: (id: string) => call<Play>("POST", `/api/plays/${id}/approve`),
  unapprove: (id: string) => call<Play>("POST", `/api/plays/${id}/unapprove`),
  approveAll: (ids: string[]) => call<{ changed: string[] }>("POST", "/api/plays/approve", { ids }),
  unapproveAll: (ids: string[]) => call<{ changed: string[] }>("POST", "/api/plays/unapprove", { ids }),
  recheckVod: (id: string) => call<Play>("POST", `/api/plays/${id}/vod/recheck`),
  providers: () => call<ProviderInfo[]>("GET", "/api/providers"),
  setActive: (id: string | null) => call<unknown>("PUT", "/api/providers/active", { id }),
  saveProviderSettings: (id: string, update: Record<string, SettingValue | null>) => call<unknown>("PUT", `/api/providers/${id}/settings`, update),
  testProvider: () => call<{ kind: string; reason?: string; detail?: string; result?: { kind: string; reason?: string; message?: string } }>("POST", "/api/providers/active/test"),
  lastfm: () => call<LastfmStatus>("GET", "/api/lastfm"),
  lastfmConnect: () => call<{ url: string }>("POST", "/api/lastfm/connect"),
  lastfmDisconnect: () => call<unknown>("POST", "/api/lastfm/disconnect"),
  scrobble: () => call<ScrobbleRun>("POST", "/api/lastfm/scrobble"),
  availableProviders: () => call<AvailableProvider[]>("GET", "/api/providers/available"),
  installProvider: (pkg: string) => call<{ ok: true; id?: string; note?: string }>("POST", "/api/providers/install", { package: pkg }),
  exportSongs: async (kind: "backup" | "csv") => (await send("GET", kind === "csv" ? "/api/export.csv" : "/api/backup")).blob(),
  restoreSongs: (backup: unknown) => call<{ added: number; skipped: number }>("POST", "/api/backup/restore", backup),
  update: () => call<{ current: string; latest: string | null; url: string }>("GET", "/api/update"),
  keys: () => call<KeyStatuses>("GET", "/api/keys"),
  saveKeys: (service: KeyService, keys: { id: string; secret: string }) => call<{ note?: string }>("PUT", `/api/keys/${service}`, keys),
  clearKeys: (service: KeyService) => call<{ note?: string }>("DELETE", `/api/keys/${service}`),
  startup: () => call<{ supported: boolean; enabled: boolean }>("GET", "/api/startup"),
  setStartup: (enabled: boolean) => call<{ supported: boolean; enabled: boolean }>("PUT", "/api/startup", { enabled }),
  settings: () => call<AppSettings>("GET", "/api/settings"),
  saveSettings: (s: AppSettings) => call<AppSettings>("PUT", "/api/settings", s),
};
