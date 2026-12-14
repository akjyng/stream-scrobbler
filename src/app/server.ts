/**
 * The local HTTP API (SPEC §9 security): bound to 127.0.0.1 by the caller; every /api route except
 * /api/health needs the pairing token; requests from web origins other than the extension (and the
 * app's own pages) are refused, even with a token.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { z } from "zod";
import { appSettingsSchema, loadAppSettings } from "./app-settings.js";
import { EDITABLE_FIELDS, type EditableField, type Repository, type ReviewStatus } from "./db/repository.js";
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
  /** VOD lookups; absent when Twitch isn't configured. */
  readonly vods?: { recheck(streamId: string): Promise<unknown> };
}

const MAX_CLIP_BYTES = 16 * 1024 * 1024;
const MAX_CLOCK_SKEW_MS = 24 * 3_600_000;
const ALLOWED_HEADERS = ["content-type", "x-scrobbler-token", "x-captured-at", "x-sample-rate", "x-channels", "x-channel"];

const clipHeaders = z.object({
  "x-captured-at": z.coerce.number().int().positive(),
  "x-sample-rate": z.coerce.number().int().min(8000).max(192000),
  "x-channels": z.enum(["1", "2"]).transform((v): 1 | 2 => (v === "1" ? 1 : 2)),
  "x-channel": z.string().regex(/^[A-Za-z0-9_]{1,50}$/, "must be a channel login (letters, digits, underscore)").optional(),
});

const playsQuery = z.object({
  filter: z.enum(["unconfirmed", "pending", "approved", "scrobbled", "rejected", "failed", "deleted"]).optional(),
  limit: z.coerce.number().int().min(1).max(1000).optional(),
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

  app.get("/api/status", () => {
    const status = host.status();
    const provider = status.pause
      ? { ...status, pause: { ...status.pause, until: Number.isFinite(status.pause.until) ? status.pause.until : null } }
      : status;
    return { provider, captureConfig: host.captureConfig() };
  });

  app.get("/api/capture-config", (_req, reply) => {
    const config = host.captureConfig();
    return config ?? reply.code(409).send({ error: "no recognition provider is active" });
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
    return repo.listPlays(
      {
        ...(q.data.filter !== undefined && { filter: q.data.filter }),
        ...(q.data.limit !== undefined && { limit: q.data.limit }),
      },
      loadAppSettings(repo),
    );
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
    unapprove: { to: "pending", from: ["approved", "failed"] },
  };
  for (const [action, t] of Object.entries(transitions)) {
    app.post<{ Params: { id: string } }>(`/api/plays/:id/${action}`, (req, reply) => {
      const r = repo.setReviewStatus(req.params.id, t.to, t.from);
      if (r === "missing") return reply.code(404).send({ error: "no such play" });
      if (r === "conflict") return reply.code(409).send({ error: `can't ${action} a play in this state` });
      return repo.getPlay(req.params.id, loadAppSettings(repo));
    });
  }

  app.post<{ Params: { id: string } }>("/api/plays/:id/vod/recheck", async (req, reply) => {
    const play = repo.getPlay(req.params.id);
    if (!play) return reply.code(404).send({ error: "no such play" });
    if (play.streamId === null) return reply.code(409).send({ error: "this play has no Twitch stream, so there is no VOD to look for" });
    if (!deps.vods) return reply.code(409).send({ error: "Twitch is not configured (TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET)" });
    await deps.vods.recheck(play.streamId);
    return repo.getPlay(req.params.id, loadAppSettings(repo));
  });

  app.get("/api/settings", () => loadAppSettings(repo));

  app.put("/api/settings", (req, reply) => {
    const stored = appSettingsSchema.safeParse(repo.getSetting("app") ?? {});
    const update = appSettingsSchema.safeParse(req.body);
    if (!update.success) return badRequest(reply, zodMessage(update.error));
    repo.setSetting("app", { ...(stored.success ? stored.data : {}), ...update.data });
    return loadAppSettings(repo);
  });

  app.get("/api/providers", () => host.list());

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
