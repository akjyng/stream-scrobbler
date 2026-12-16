/**
 * The local HTTP API (SPEC §9 security): bound to 127.0.0.1 by the caller; every /api route except
 * /api/health needs the pairing token; requests from web origins other than the extension (and the
 * app's own pages) are refused, even with a token.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { z } from "zod";
import { appSettingsSchema, loadAppSettings } from "./app-settings.js";
import type { UpdateStatus } from "./update-check.js";
import type { StreamState } from "./twitch/streams.js";
import { COVER_DOMAINS, type PlayCovers } from "./metadata/artwork.js";
import { LASTFM_NOT_SET_UP, type LastfmService } from "./lastfm/service.js";
import { EDITABLE_FIELDS, type EditableField, type Repository, type ReviewStatus } from "./db/repository.js";
import { createBackup, readBackup, toCsv } from "./backup.js";
import { KEY_SERVICES, type KeyPair, type KeyService, type KeyStatus, type KeyUpdate } from "./service-keys.js";
import type { RecognitionPipeline } from "./pipeline.js";
import type { ProviderHost } from "./providers/host.js";

export interface ServerDeps {
  readonly repo: Repository;
  readonly host: ProviderHost;
  readonly pipeline: RecognitionPipeline;
  readonly pairingToken: string;
  /** Whether a request's Origin header is allowed (requests without Origin are allowed). */
  readonly isAllowedOrigin: (origin: string) => boolean;
  readonly version: string;
  readonly now?: () => number;
  /** Starting with the computer; absent when the app can't arrange it (run from a terminal). */
  readonly startup?: StartupControl;
  /** Whether a channel is live; absent when Twitch isn't configured. */
  readonly streams?: { current(channel: string): Promise<StreamState> };
  /** VOD lookups; undefined while Twitch isn't set up. Read on each use. */
  readonly vods?: { recheck(streamId: string): Promise<unknown> } | undefined;
  /** Folder with the built review page (index.html, app.js, …). */
  readonly uiDir?: string;
  readonly lastfm?: LastfmService;
  /** Album covers for the review page. */
  readonly artwork?: Pick<PlayCovers, "get">;
  /** The app's own API keys. */
  readonly keys?: KeyStore;
  /** Whether a newer version has been released. */
  readonly updates?: { status(): UpdateStatus };
  /** Providers listed as available in providers.json, installable from the page. */
  readonly catalogue?: ProviderCatalogue;
}

export interface KeyStore {
  status(service: KeyService): KeyStatus;
  save(service: KeyService, keys: KeyPair): Promise<KeyUpdate>;
  clear(service: KeyService): KeyUpdate;
}

export interface StartupControl {
  isEnabled(): boolean;
  setEnabled(on: boolean): void;
}

export interface AvailableProviderInfo {
  readonly package: string;
  readonly name?: string;
  readonly description?: string;
  readonly installed: boolean;
}

export interface ProviderCatalogue {
  available(): AvailableProviderInfo[];
  /** Install a package listed as available, and load it. */
  install(packageName: string): Promise<{ ok: true; id?: string; note?: string } | { ok: false; error: string }>;
}

const keyParam = z.enum(KEY_SERVICES);
const keyText = z.string().trim().regex(/^[A-Za-z0-9]{1,200}$/, "must be letters and digits only");
const keysBody = z.strictObject({ id: keyText, secret: keyText });
const startupBody = z.strictObject({ enabled: z.boolean() });
const installBody = z.strictObject({ package: z.string().min(1).max(214) });

const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c] ?? c);
}

function messagePage(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:36rem;margin:3rem auto;padding:0 1rem}</style></head>
<body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(body)}</p><p><a href="/">Back to the review page</a></p></body></html>`;
}

const DEFAULT_UI_DIR = fileURLToPath(new URL("../../dist/ui/", import.meta.url));
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const CONTENT_TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};
// The page may be framed by the extension's side panel, so no X-Frame-Options.
const PAGE_CSP =
  `default-src 'self'; img-src 'self' data: ${COVER_DOMAINS.map((d) => `https://${d} https://*.${d}`).join(" ")}; style-src 'self' 'unsafe-inline'; connect-src 'self'; ` +
  "frame-ancestors 'self' chrome-extension: moz-extension:; base-uri 'none'; form-action 'none'";

function hostName(host: string | undefined): string {
  if (host === undefined) return "";
  return host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : (host.split(":")[0] ?? "");
}

const MAX_CLIP_BYTES = 16 * 1024 * 1024;
const MAX_BACKUP_BYTES = 256 * 1024 * 1024;
const MAX_CLOCK_SKEW_MS = 24 * 3_600_000;
const channelLogin = z.string().regex(/^[A-Za-z0-9_]{1,50}$/, "must be a channel login (letters, digits, underscore)");

const ALLOWED_HEADERS = ["content-type", "x-scrobbler-token", "x-captured-at", "x-sample-rate", "x-channels", "x-channel"];

const clipHeaders = z.object({
  "x-captured-at": z.coerce.number().int().positive(),
  "x-sample-rate": z.coerce.number().int().min(8000).max(192000),
  "x-channels": z.enum(["1", "2"]).transform((v): 1 | 2 => (v === "1" ? 1 : 2)),
  "x-channel": channelLogin.optional(),
});

const captureConfigQuery = z.object({ channel: channelLogin.optional() });

const playsQuery = z.object({
  filter: z.enum(["unconfirmed", "pending", "approved", "scrobbled", "rejected", "failed", "deleted"]).optional(),
  limit: z.coerce.number().int().min(1).max(1000).optional(),
  q: z.string().max(200).optional(),
});

const activeBody = z.object({ id: z.string().min(1).nullable() });
const text = z.string().trim().min(1).max(1000);
const playPatchBody = z.strictObject({
  artist: text.optional(),
  title: text.optional(),
  album: z.string().trim().max(1000).nullable().optional(),
  durationSec: z.number().positive().max(86_400).nullable().optional(),
  estimatedStart: z.number().int().positive().optional(),
  vodOffsetAdjustSec: z.number().min(-3600).max(3600).optional(),
  revert: z.array(z.enum(EDITABLE_FIELDS as [EditableField, ...EditableField[]])).optional(),
});
const bulkBody = z.strictObject({ ids: z.array(z.string().min(1).max(100)).min(1).max(1000) });
const settingsBody = z.record(z.string(), z.unknown());

function digest(s: string): Buffer {
  return createHash("sha256").update(s).digest();
}

function badRequest(reply: FastifyReply, error: string, extra: object = {}) {
  return reply.code(400).send({ error, ...extra });
}

function zodMessage(e: z.ZodError): string {
  return e.issues.map((i) => `${i.path.join(".") || "(body)"}: ${i.message}`).join("; ");
}

export async function buildServer(deps: ServerDeps): Promise<FastifyInstance> {
  const { repo, host, pipeline } = deps;
  const now = deps.now ?? Date.now;
  const tokenDigest = digest(deps.pairingToken);
  const app = Fastify({ logger: false, bodyLimit: 1024 * 1024 });

  app.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: MAX_CLIP_BYTES }, (_req, body, done) => {
    done(null, body);
  });

  app.addHook("onRequest", async (req, reply) => {
    // Only answer requests addressed to loopback: defeats DNS rebinding, where a web page
    // points its own host name at 127.0.0.1 to read this app as same-origin.
    if (!LOOPBACK_HOSTS.has(hostName(req.headers.host).toLowerCase())) {
      return reply.code(403).send({ error: "requests must be addressed to localhost or 127.0.0.1" });
    }
    const origin = req.headers.origin;
    if (origin !== undefined) {
      if (!deps.isAllowedOrigin(origin)) return reply.code(403).send({ error: "origin not allowed" });
      reply.header("access-control-allow-origin", origin);
      reply.header("vary", "Origin");
      reply.header("access-control-allow-headers", ALLOWED_HEADERS.join(", "));
      reply.header("access-control-allow-methods", "GET, POST, PUT, DELETE, OPTIONS");
    }
    if (req.method === "OPTIONS") return reply.code(204).send();
    if (req.url.startsWith("/api/") && req.url !== "/api/health") {
      const given = req.headers["x-scrobbler-token"];
      if (typeof given !== "string" || !timingSafeEqual(digest(given), tokenDigest)) {
        return reply.code(401).send({ error: "missing or wrong pairing token" });
      }
    }
    return undefined;
  });

  app.get("/api/health", () => ({ ok: true, version: deps.version }));

  const lastfm = deps.lastfm;
  app.get("/api/lastfm", () => lastfm?.status() ?? { configured: false, connected: false, user: null, needsReconnect: false, blockedUntil: null, lastRun: null });
  app.post("/api/lastfm/connect", (req, reply) => {
    if (!lastfm?.status().configured) return reply.code(409).send({ error: LASTFM_NOT_SET_UP });
    // The Host header is already checked to be loopback; Last.fm sends the browser back there.
    return { url: lastfm.startAuth(`http://${req.headers.host ?? "127.0.0.1"}`) };
  });
  app.post("/api/lastfm/disconnect", () => {
    lastfm?.disconnect();
    return { ok: true };
  });
  app.post("/api/lastfm/scrobble", async (_req, reply) => {
    if (!lastfm) return reply.code(409).send({ error: LASTFM_NOT_SET_UP });
    return lastfm.scrobbleApproved();
  });
  // Last.fm redirects the browser here after sign-in: a top-level navigation, so no pairing
  // token. The one-time state (from /api/lastfm/connect, which needs the token) stands in for it.
  app.get<{ Querystring: { state?: string; token?: string } }>("/lastfm/callback", async (req, reply) => {
    const { state, token } = req.query;
    const page = (code: number, title: string, body: string) =>
      reply.code(code).type("text/html; charset=utf-8").header("cache-control", "no-store").header("referrer-policy", "no-referrer").send(messagePage(title, body));
    if (!lastfm?.status().configured) return page(409, "Last.fm isn't configured", LASTFM_NOT_SET_UP);
    if (typeof state !== "string" || typeof token !== "string" || state === "" || token === "") {
      return page(400, "Last.fm sign-in failed", "The link is missing its parameters. Start again from Settings.");
    }
    const result = await lastfm.completeAuth(state, token);
    return result.ok
      ? page(200, "Connected to Last.fm", `Connected as ${result.user}. You can close this tab.`)
      : page(400, "Last.fm sign-in failed", result.error);
  });

  const uiDir = resolve(deps.uiDir ?? DEFAULT_UI_DIR);
  const tokenMeta = `<meta name="scrobbler-token" content="${deps.pairingToken.replace(/[^A-Za-z0-9_-]/g, "")}">`;

  app.get("/", async (_req, reply) => {
    let html: string;
    try {
      html = await readFile(resolve(uiDir, "index.html"), "utf8");
    } catch {
      return reply.code(503).type("text/plain; charset=utf-8").send("The review page isn't built. Run: npm run build:ui");
    }
    return reply
      .type("text/html; charset=utf-8")
      .header("content-security-policy", PAGE_CSP)
      .header("cache-control", "no-store")
      .header("referrer-policy", "no-referrer")
      .send(html.replace("<!-- scrobbler-token -->", tokenMeta));
  });

  app.get<{ Params: { "*": string } }>("/ui/*", async (req, reply) => {
    const rel = req.params["*"];
    const file = resolve(uiDir, rel);
    const type = CONTENT_TYPES[extname(file)];
    if (!/^[A-Za-z0-9._/-]+$/.test(rel) || !file.startsWith(uiDir + sep) || type === undefined) {
      return reply.code(404).send({ error: "not found" });
    }
    let body: Buffer;
    try {
      body = await readFile(file);
    } catch {
      return reply.code(404).send({ error: "not found" });
    }
    return reply.type(type).header("cache-control", "no-cache").send(body);
  });

  app.get("/api/status", () => {
    const status = host.status();
    const provider = status.pause
      ? { ...status, pause: { ...status.pause, until: Number.isFinite(status.pause.until) ? status.pause.until : null } }
      : status;
    return { provider, captureConfig: host.captureConfig() };
  });

  app.get("/api/capture-config", async (req, reply) => {
    const q = captureConfigQuery.safeParse(req.query);
    if (!q.success) return badRequest(reply, zodMessage(q.error));
    const config = host.captureConfig();
    if (!config) return reply.code(409).send({ error: "no recognition provider is active" });
    const stream = q.data.channel !== undefined ? await deps.streams?.current(q.data.channel) : undefined;
    return { ...config, ...(stream && stream.status !== "unknown" && { live: stream.status === "live" }) };
  });

  app.post("/api/clips", { bodyLimit: MAX_CLIP_BYTES }, async (req, reply) => {
    const headers = clipHeaders.safeParse(req.headers);
    if (!headers.success) return badRequest(reply, zodMessage(headers.error));
    const h = headers.data;
    if (Math.abs(h["x-captured-at"] - now()) > MAX_CLOCK_SKEW_MS) {
      return badRequest(reply, "x-captured-at is more than a day away from the server clock");
    }
    const body = req.body;
    if (!Buffer.isBuffer(body)) return badRequest(reply, "body must be application/octet-stream PCM");
    const frameBytes = 2 * h["x-channels"];
    if (body.length === 0 || body.length % frameBytes !== 0) {
      return badRequest(reply, `body must be a non-empty whole number of ${String(frameBytes)}-byte frames (16-bit little-endian PCM)`);
    }
    // Copy into an aligned buffer: Node's Buffer may start at an odd byte offset.
    const pcm = new Int16Array(body.length / 2);
    Buffer.from(pcm.buffer).set(body);
    return pipeline.handleClip(h["x-channel"] !== undefined ? { channel: h["x-channel"] } : {}, {
      pcm,
      sampleRate: h["x-sample-rate"],
      channels: h["x-channels"],
      capturedAt: h["x-captured-at"],
    });
  });

  app.get("/api/plays", (req, reply) => {
    const q = playsQuery.safeParse(req.query);
    if (!q.success) return badRequest(reply, zodMessage(q.error));
    const settings = loadAppSettings(repo);
    const plays = repo.listPlays(
      {
        ...(q.data.filter !== undefined && { filter: q.data.filter }),
        ...(q.data.limit !== undefined && { limit: q.data.limit }),
        ...(q.data.q !== undefined && { search: q.data.q }),
      },
      settings,
    );
    const duplicates = repo.listDuplicates();
    return plays.map((p) => ({ ...p, duplicate: duplicates.get(p.id) ?? null, artworkUrl: settings.showArtwork ? (deps.artwork?.get(p) ?? null) : null }));
  });

  app.patch<{ Params: { id: string } }>("/api/plays/:id", (req, reply) => {
    const b = playPatchBody.safeParse(req.body);
    if (!b.success) return badRequest(reply, zodMessage(b.error));
    const { vodOffsetAdjustSec, revert, ...edits } = b.data;
    const id = req.params.id;
    if (!repo.getPlay(id)) return reply.code(404).send({ error: "no such play" });
    if (vodOffsetAdjustSec !== undefined) repo.setVodOffsetAdjust(id, vodOffsetAdjustSec);
    const set = Object.fromEntries(Object.entries(edits).filter(([, v]) => v !== undefined));
    if (Object.keys(set).length > 0 || revert) repo.editPlay(id, set, revert ?? []);
    return repo.getPlay(id, loadAppSettings(repo));
  });

  app.delete<{ Params: { id: string } }>("/api/plays/:id", (req, reply) =>
    repo.setDeleted(req.params.id, true) ? { ok: true } : reply.code(404).send({ error: "no such play" }),
  );

  app.post<{ Params: { id: string } }>("/api/plays/:id/restore", (req, reply) =>
    repo.setDeleted(req.params.id, false) ? repo.getPlay(req.params.id, loadAppSettings(repo)) : reply.code(404).send({ error: "no such play" }),
  );

  const transitions: Record<"approve" | "unapprove", { to: ReviewStatus; from: ReviewStatus[] }> = {
    approve: { to: "approved", from: ["pending", "failed", "rejected"] },
    unapprove: { to: "pending", from: ["approved", "failed", "rejected"] },
  };
  for (const [action, t] of Object.entries(transitions)) {
    app.post<{ Params: { id: string } }>(`/api/plays/:id/${action}`, (req, reply) => {
      const r = repo.setReviewStatus(req.params.id, t.to, t.from);
      if (r === "missing") return reply.code(404).send({ error: "no such play" });
      if (r === "conflict") return reply.code(409).send({ error: `can't ${action} a play in this state` });
      return repo.getPlay(req.params.id, loadAppSettings(repo));
    });
  }

  app.get("/api/backup", () => createBackup(repo.exportPlays(), now()));
  app.get("/api/export.csv", (_req, reply) =>
    reply.type("text/csv; charset=utf-8").send(toCsv(repo.listPlays({ limit: Number.MAX_SAFE_INTEGER }, loadAppSettings(repo)))),
  );
  app.post("/api/backup/restore", { bodyLimit: MAX_BACKUP_BYTES }, (req, reply) => {
    const backup = readBackup(req.body);
    return backup.ok ? repo.importPlays(backup.songs) : badRequest(reply, backup.error);
  });

  // Many at once: only songs that need no second look, checked again here as the page may be behind.
  app.post("/api/plays/approve", (req, reply) => {
    const b = bulkBody.safeParse(req.body);
    if (!b.success) return badRequest(reply, zodMessage(b.error));
    const duplicates = repo.listDuplicates();
    const ready = (id: string) => {
      const p = repo.getPlay(id);
      return p !== undefined && !p.deleted && p.confirmed && p.eligibility.eligible && !duplicates.has(id);
    };
    return { changed: b.data.ids.filter((id) => ready(id) && repo.setReviewStatus(id, "approved", ["pending"]) === "ok") };
  });
  app.post("/api/plays/unapprove", (req, reply) => {
    const b = bulkBody.safeParse(req.body);
    if (!b.success) return badRequest(reply, zodMessage(b.error));
    return { changed: b.data.ids.filter((id) => repo.setReviewStatus(id, "pending", ["approved"]) === "ok") };
  });

  app.post<{ Params: { id: string } }>("/api/plays/:id/vod/recheck", async (req, reply) => {
    const play = repo.getPlay(req.params.id);
    if (!play) return reply.code(404).send({ error: "no such play" });
    if (play.streamId === null) return reply.code(409).send({ error: "this play has no Twitch stream, so there is no VOD to look for" });
    if (!deps.vods) return reply.code(409).send({ error: "Twitch isn't set up: add its keys under Settings" });
    await deps.vods.recheck(play.streamId);
    return repo.getPlay(req.params.id, loadAppSettings(repo));
  });

  app.get("/api/update", () => deps.updates?.status() ?? { current: deps.version, latest: null, url: "" });

  app.get("/api/settings", () => loadAppSettings(repo));

  app.put("/api/settings", (req, reply) => {
    const stored = appSettingsSchema.safeParse(repo.getSetting("app") ?? {});
    const update = appSettingsSchema.safeParse(req.body);
    if (!update.success) return badRequest(reply, zodMessage(update.error));
    repo.setSetting("app", { ...(stored.success ? stored.data : {}), ...update.data });
    return loadAppSettings(repo);
  });

  const startupState = () => ({ supported: deps.startup !== undefined, enabled: deps.startup?.isEnabled() ?? false });
  app.get("/api/startup", startupState);
  app.put("/api/startup", (req, reply) => {
    const b = startupBody.safeParse(req.body);
    if (!b.success) return badRequest(reply, zodMessage(b.error));
    if (!deps.startup) return reply.code(409).send({ error: "only the desktop app can start with the computer" });
    deps.startup.setEnabled(b.data.enabled);
    return startupState(); // what the system says now, which may differ from what was asked
  });

  // Whether each service has keys, never the keys themselves.
  const keyStatus = () => Object.fromEntries(KEY_SERVICES.map((s) => [s, deps.keys?.status(s) ?? { source: "unset" }]));
  app.get("/api/keys", keyStatus);
  app.put<{ Params: { service: string } }>("/api/keys/:service", async (req, reply) => {
    const service = keyParam.safeParse(req.params.service);
    if (!service.success || !deps.keys) return reply.code(404).send({ error: "no such service" });
    const b = keysBody.safeParse(req.body);
    if (!b.success) return badRequest(reply, zodMessage(b.error));
    const r = await deps.keys.save(service.data, b.data);
    return r.ok ? r : badRequest(reply, r.error);
  });
  app.delete<{ Params: { service: string } }>("/api/keys/:service", (req, reply) => {
    const service = keyParam.safeParse(req.params.service);
    if (!service.success || !deps.keys) return reply.code(404).send({ error: "no such service" });
    const r = deps.keys.clear(service.data);
    return r.ok ? r : badRequest(reply, r.error);
  });

  app.get("/api/providers", () => host.list());
  app.get("/api/providers/available", () => deps.catalogue?.available() ?? []);
  app.post("/api/providers/install", async (req, reply) => {
    const b = installBody.safeParse(req.body);
    if (!b.success) return badRequest(reply, zodMessage(b.error));
    if (!deps.catalogue) return badRequest(reply, "no providers are listed as available in providers.json");
    const result = await deps.catalogue.install(b.data.package);
    return result.ok ? result : reply.code(400).send({ error: result.error });
  });

  app.put("/api/providers/active", async (req, reply) => {
    const b = activeBody.safeParse(req.body);
    if (!b.success) return badRequest(reply, zodMessage(b.error));
    const r = await host.setActive(b.data.id);
    return r.ok ? { ok: true } : badRequest(reply, r.error);
  });

  app.put<{ Params: { id: string } }>("/api/providers/:id/settings", (req, reply) => {
    const b = settingsBody.safeParse(req.body);
    if (!b.success) return badRequest(reply, zodMessage(b.error));
    const r = host.updateSettings(req.params.id, b.data);
    return r.ok ? { ok: true } : badRequest(reply, "invalid settings", { problems: r.problems });
  });

  app.post("/api/providers/active/test", async (_req, reply) => {
    const config = host.captureConfig();
    if (!config) return reply.code(409).send({ error: "no recognition provider is active" });
    const frames = Math.round(config.clipLengthSec * config.sampleRate);
    const outcome = await host.recognise({
      pcm: new Int16Array(frames * config.channels),
      sampleRate: config.sampleRate,
      channels: config.channels,
      capturedAt: now(),
    });
    return outcome;
  });

  await app.ready();
  return app;
}
