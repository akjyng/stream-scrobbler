import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createFakeProvider, type FakeProviderOptions } from "@stream-scrobbler/provider-fake";
import { openDatabase } from "../../src/app/db/database.js";
import { Repository } from "../../src/app/db/repository.js";
import { RecognitionPipeline } from "../../src/app/pipeline.js";
import { ProviderHost } from "../../src/app/providers/host.js";
import { buildServer, type StartupControl } from "../../src/app/server.js";
import { DEFAULT_PLAY_SETTINGS, type Play } from "../../src/core/plays.js";
import type { StreamState } from "../../src/app/twitch/streams.js";
import { loadAppSettings } from "../../src/app/app-settings.js";

const TOKEN = "test-pairing-token";
const EXT = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
let close: (() => Promise<void>) | undefined;
afterEach(async () => { await close?.(); });

async function setup(fakeOpts: FakeProviderOptions = {}, active: string | null = "fake", stream?: StreamState, startup?: StartupControl) {
  const now = Date.now();
  const repo = new Repository(openDatabase(":memory:"));
  const fake = createFakeProvider({
    ...fakeOpts,
    manifest: { settings: [{ key: "apiToken", label: "Token", required: false, type: "secret" }], ...fakeOpts.manifest },
  });
  const host = new ProviderHost({
    loaded: [
      { status: "loaded", packageName: "@stream-scrobbler/provider-fake", source: "bundled", provider: fake },
      { status: "failed", packageName: "broken", error: "failed to load: x" },
    ],
    active, settingsStore: repo.providerSettings, usageStore: repo.usageStore, env: {},
    fetch: () => Promise.reject(new Error("offline")),
    capturePrefs: () => ({ captureIntervalSec: loadAppSettings(repo).captureIntervalSec }), userDailyCap: () => undefined,
  });
  const pipeline = new RecognitionPipeline({ repo, host, durations: { lookup: () => Promise.resolve(undefined) }, playSettings: () => DEFAULT_PLAY_SETTINGS });
  const app = await buildServer({
    repo, host, pipeline, pairingToken: TOKEN, isAllowedOrigin: (o) => o === EXT, version: "test",
    ...(startup && { startup }),
    ...(stream && { streams: { current: () => Promise.resolve(stream) } }),
    uiDir: fileURLToPath(new URL("../fixtures/ui/", import.meta.url)),
  });
  close = () => app.close();
  return { app, repo, host, fake, now };
}

function songPlay(id: string, over: Partial<Play> = {}): Play {
  const start = Date.now() - 3_600_000;
  return {
    id, songKey: `t:${id}`, providerId: "fake", track: { artist: "A", title: `T ${id}`, durationSec: 200 },
    observationIds: ["1", "2"], impliedStarts: [start], estimatedStart: start, startApproximate: false,
    detectedAt: start + 30_000, heardFrom: start + 30_000, heardUntil: start + 190_000, lastMatchAt: start + 180_000,
    confirmed: true, closed: true, closedReason: "duration", closedAt: start + 210_000, ignoreDuration: false, ...over,
  };
}

const auth = { "x-scrobbler-token": TOKEN };

function pcmBody(seconds: number, rate = 16000, channels = 1): Buffer {
  return Buffer.alloc(seconds * rate * channels * 2);
}
function clipHeaders(now: number, extra: Record<string, string> = {}) {
  return { ...auth, "content-type": "application/octet-stream", "x-captured-at": String(now), "x-sample-rate": "16000", "x-channels": "1", "x-channel": "somechannel", ...extra };
}

describe("server: access control", () => {
  it("serves health without a token", async () => {
    const { app } = await setup();
    const r = await app.inject({ method: "GET", url: "/api/health" });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ ok: true, version: "test" });
  });

  it("requires the pairing token for API routes", async () => {
    const { app } = await setup();
    expect((await app.inject({ method: "GET", url: "/api/status" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/status", headers: { "x-scrobbler-token": "wrong" } })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/status", headers: auth })).statusCode).toBe(200);
  });

  it("refuses requests from other web origins, even with the token", async () => {
    const { app } = await setup();
    const r = await app.inject({ method: "GET", url: "/api/status", headers: { ...auth, origin: "https://evil.example" } });
    expect(r.statusCode).toBe(403);
  });

  it("allows the extension origin and answers CORS preflights", async () => {
    const { app } = await setup();
    const pre = await app.inject({ method: "OPTIONS", url: "/api/clips", headers: { origin: EXT, "access-control-request-method": "POST" } });
    expect(pre.statusCode).toBe(204);
    expect(pre.headers["access-control-allow-origin"]).toBe(EXT);
    expect(String(pre.headers["access-control-allow-headers"])).toContain("x-scrobbler-token");
    const r = await app.inject({ method: "GET", url: "/api/status", headers: { ...auth, origin: EXT } });
    expect(r.statusCode).toBe(200);
    expect(r.headers["access-control-allow-origin"]).toBe(EXT);
  });
});

describe("server: approving many songs", () => {
  it("approves only confirmed, scrobblable songs still to review, and can undo it", async () => {
    const { app, repo } = await setup();
    for (const id of ["a", "b", "gone", "no"]) repo.upsertPlay(songPlay(id), {});
    repo.upsertPlay(songPlay("once", { confirmed: false }), {});
    repo.upsertPlay(songPlay("short", { heardFrom: 1000, heardUntil: 2000, estimatedStart: Date.now() - 60_000 }), {});
    repo.upsertPlay(songPlay("twin1", { track: { artist: "B", title: "Same", durationSec: 200 } }), {});
    repo.upsertPlay(songPlay("twin2", { track: { artist: "b", title: "Same (Live)", durationSec: 200 } }), {});
    repo.setDeleted("gone", true);
    repo.setReviewStatus("no", "rejected", ["pending"]);
    const post = async (action: string, ids: string[]) => (await app.inject({ method: "POST", url: `/api/plays/${action}`, headers: auth, payload: { ids } })).json<{ changed: string[] }>().changed;
    expect(await post("approve", ["a", "b", "gone", "no", "once", "short", "missing", "twin1", "twin2"])).toEqual(["a", "b"]);
    expect(repo.getPlay("a")?.reviewStatus).toBe("approved");
    const listed = (await app.inject({ method: "GET", url: "/api/plays", headers: auth })).json<{ id: string; duplicate: { id: string } | null }[]>();
    expect(Object.fromEntries(listed.map((p) => [p.id, p.duplicate?.id ?? null]))).toMatchObject({ a: null, twin1: "twin2", twin2: "twin1" });
    repo.editPlay("twin1", { title: "Different" });
    expect(repo.listDuplicates().size).toBe(0);
    repo.editPlay("twin1", {}, ["title"]);
    repo.setDeleted("twin1", true);
    expect(repo.listDuplicates().size).toBe(0);
    repo.setScrobbleResult("b", "scrobbled", null);
    expect(await post("unapprove", ["a", "b"])).toEqual(["a"]);
    expect(repo.getPlay("a")?.reviewStatus).toBe("pending");
    expect((await app.inject({ method: "POST", url: "/api/plays/approve", headers: auth, payload: { ids: [] } })).statusCode).toBe(400);
  });
});

describe("server: searching plays", () => {
  it("finds every word in what the list shows, ignoring case and accents", async () => {
    const { app, repo } = await setup();
    repo.upsertPlay(songPlay("a", { track: { artist: "Beyoncé", title: "Halo", album: "I Am… 100%" } }), { channel: "chan" });
    repo.upsertPlay(songPlay("b", { track: { artist: "Sigur Rós", title: "Hoppípolla" } }), { channel: "other" });
    const find = async (q: string, extra = "") => (await app.inject({ method: "GET", url: `/api/plays?q=${encodeURIComponent(q)}${extra}`, headers: auth })).json<{ id: string }[]>().map((p) => p.id);
    expect(await find("beyonce HALO")).toEqual(["a"]);
    expect(await find("ros other")).toEqual(["b"]);
    expect(await find("100%")).toEqual(["a"]);
    expect(await find("halo hoppipolla")).toEqual([]);
    expect((await find("  ")).length).toBe(2);
    expect(await find("halo", "&filter=approved")).toEqual([]);
    repo.editPlay("a", { title: "Crazy in Love" });
    expect(await find("halo")).toEqual([]);
    expect(await find("crazy")).toEqual(["a"]);
  });
});

describe("server: clips", () => {
  it("recognises an uploaded clip and returns the outcome and play", async () => {
    const { app, now, fake } = await setup({ script: [{ kind: "match", track: { artist: "A", title: "T", songOffsetSec: 20 } }] });
    const r = await app.inject({ method: "POST", url: "/api/clips", headers: clipHeaders(now), payload: pcmBody(2) });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ outcome: "match", play: { artist: "A", title: "T", channel: "somechannel", confirmed: false } });
    expect(fake.received[0]?.pcm.length).toBe(32000);
    expect(fake.received[0]?.capturedAt).toBe(now);
  });

  it.each([
    ["missing captured-at", { "x-captured-at": "" }],
    ["non-numeric sample rate", { "x-sample-rate": "fast" }],
    ["three channels", { "x-channels": "3" }],
    ["capture time a week off", { "x-captured-at": String(Date.now() - 7 * 86_400_000) }],
    ["bad channel name", { "x-channel": "../etc" }],
  ])("rejects %s with 400", async (_n, extra) => {
    const { app, now } = await setup();
    const r = await app.inject({ method: "POST", url: "/api/clips", headers: clipHeaders(now, extra), payload: pcmBody(1) });
    expect(r.statusCode).toBe(400);
    expect(r.json<{ error: unknown }>().error).toBeTypeOf("string");
  });

  it("rejects an empty or odd-length body", async () => {
    const { app, now } = await setup();
    for (const payload of [Buffer.alloc(0), Buffer.alloc(3)]) {
      const r = await app.inject({ method: "POST", url: "/api/clips", headers: clipHeaders(now), payload });
      expect(r.statusCode).toBe(400);
    }
  });

  it("reports a skipped clip (wrong format for the provider) as 200 with the reason", async () => {
    const { app, now } = await setup();
    const r = await app.inject({ method: "POST", url: "/api/clips", headers: clipHeaders(now, { "x-sample-rate": "44100" }), payload: pcmBody(1, 44100) });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ outcome: "skipped" });
  });
});

describe("server: status, capture config, plays", () => {
  it("returns the capture configuration, or 409 with no active provider", async () => {
    const { app } = await setup();
    expect((await app.inject({ method: "GET", url: "/api/capture-config", headers: auth })).json()).toEqual({
      sampleRate: 16000, channels: 1, clipLengthSec: 10, captureIntervalSec: 30,
    });
    const idle = await setup({}, null);
    expect((await idle.app.inject({ method: "GET", url: "/api/capture-config", headers: auth })).statusCode).toBe(409);
  });

  it("turns starting with the computer on and off, reporting what the system says", async () => {
    let on = false;
    let allowed = true;
    const { app } = await setup({}, "fake", undefined, { isEnabled: () => on, setEnabled: (v) => { if (allowed) on = v; } });
    const put = (payload: object) => app.inject({ method: "PUT", url: "/api/startup", headers: auth, payload });
    expect((await app.inject({ method: "GET", url: "/api/startup", headers: auth })).json()).toEqual({ supported: true, enabled: false });
    expect((await put({ enabled: true })).json()).toEqual({ supported: true, enabled: true });
    allowed = false;
    expect((await put({ enabled: false })).json()).toEqual({ supported: true, enabled: true });
    expect((await put({ enabled: "yes" })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: "/api/startup", payload: { enabled: true } })).statusCode).toBe(401);
  });

  it("can't start with the computer when run from a terminal", async () => {
    const { app } = await setup();
    expect((await app.inject({ method: "GET", url: "/api/startup", headers: auth })).json()).toEqual({ supported: false, enabled: false });
    expect((await app.inject({ method: "PUT", url: "/api/startup", headers: auth, payload: { enabled: true } })).statusCode).toBe(409);
  });

  it("says whether a channel is live when asked about one, if it knows", async () => {
    const live = async (stream?: StreamState) => {
      const { app } = await setup({}, "fake", stream);
      return (await app.inject({ method: "GET", url: "/api/capture-config?channel=chan", headers: auth })).json<{ live?: boolean }>().live;
    };
    expect(await live({ status: "offline" })).toBe(false);
    expect(await live({ status: "live", stream: { id: "1", userId: "2", startedAt: 0 } as never })).toBe(true);
    expect(await live({ status: "unknown", reason: "x" })).toBeUndefined();
    expect(await live()).toBeUndefined();
    const { app } = await setup();
    expect((await app.inject({ method: "GET", url: "/api/capture-config?channel=a%2Fb", headers: auth })).statusCode).toBe(400);
  });

  it("serialises an indefinite pause as until: null", async () => {
    const { app, now } = await setup({ script: [{ kind: "error", reason: "auth", message: "bad key" }] });
    await app.inject({ method: "POST", url: "/api/clips", headers: clipHeaders(now), payload: pcmBody(1) });
    const status = (await app.inject({ method: "GET", url: "/api/status", headers: auth })).json<{ provider: unknown }>();
    expect(status.provider).toMatchObject({ state: "paused", pause: { reason: "auth", until: null } });
  });

  it("lists plays with an optional filter", async () => {
    const { app, now } = await setup({ script: [{ kind: "match", track: { artist: "A", title: "T", songOffsetSec: 20 } }] });
    await app.inject({ method: "POST", url: "/api/clips", headers: clipHeaders(now), payload: pcmBody(1) });
    expect((await app.inject({ method: "GET", url: "/api/plays", headers: auth })).json()).toHaveLength(1);
    expect((await app.inject({ method: "GET", url: "/api/plays?filter=unconfirmed", headers: auth })).json()).toHaveLength(1);
    expect((await app.inject({ method: "GET", url: "/api/plays?filter=approved", headers: auth })).json()).toHaveLength(0);
    expect((await app.inject({ method: "GET", url: "/api/plays?filter=bogus", headers: auth })).statusCode).toBe(400);
  });
});

describe("server: providers", () => {
  it("lists providers without secret values", async () => {
    const { app, host } = await setup();
    host.updateSettings("fake", { apiToken: "very-secret" });
    const r = await app.inject({ method: "GET", url: "/api/providers", headers: auth });
    expect(r.json()).toHaveLength(2);
    expect(r.body).not.toContain("very-secret");
  });

  it("switches the active provider", async () => {
    const { app } = await setup();
    expect((await app.inject({ method: "PUT", url: "/api/providers/active", headers: auth, payload: { id: null } })).statusCode).toBe(200);
    expect((await app.inject({ method: "PUT", url: "/api/providers/active", headers: auth, payload: { id: "nope" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: "/api/providers/active", headers: auth, payload: { id: "fake" } })).statusCode).toBe(200);
  });

  it("validates and saves provider settings", async () => {
    const { app, repo } = await setup();
    const ok = await app.inject({ method: "PUT", url: "/api/providers/fake/settings", headers: auth, payload: { apiToken: "t" } });
    expect(ok.statusCode).toBe(200);
    expect(repo.providerSettings.get("fake")).toEqual({ apiToken: "t" });
    const bad = await app.inject({ method: "PUT", url: "/api/providers/fake/settings", headers: auth, payload: { colour: "red" } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json<{ problems: { key: string }[] }>().problems[0]?.key).toBe("colour");
  });

  it("tests the active provider with a short silent clip", async () => {
    const { app, fake } = await setup();
    const r = await app.inject({ method: "POST", url: "/api/providers/active/test", headers: auth });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ kind: "recognised", result: { kind: "no-match" } });
    expect(fake.received[0]?.pcm.every((s) => s === 0)).toBe(true);
  });
});

describe("server: app settings", () => {
  it("returns defaults and saves a partial update", async () => {
    const { app, repo } = await setup();
    const before = (await app.inject({ method: "GET", url: "/api/settings", headers: auth })).json<{ captureIntervalSec: number }>();
    expect(before.captureIntervalSec).toBe(30);
    const r = await app.inject({ method: "PUT", url: "/api/settings", headers: auth, payload: { captureIntervalSec: 60, providerDailyCaps: { fake: 5 } } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ captureIntervalSec: 60, minConfirmations: 2, providerDailyCaps: { fake: 5 } });
    expect(repo.getSetting("app")).toEqual({ captureIntervalSec: 60, providerDailyCaps: { fake: 5 } });
    const again = await app.inject({ method: "PUT", url: "/api/settings", headers: auth, payload: { minConfirmations: 3 } });
    expect(again.json()).toMatchObject({ captureIntervalSec: 60, minConfirmations: 3 });
  });

  it("rejects invalid or unknown settings without saving", async () => {
    const { app, repo } = await setup();
    for (const payload of [{ captureIntervalSec: 1 }, { colour: "red" }]) {
      const r = await app.inject({ method: "PUT", url: "/api/settings", headers: auth, payload });
      expect(r.statusCode).toBe(400);
    }
    expect(repo.getSetting("app")).toBeUndefined();
  });

  it("the new capture interval shows in the capture config", async () => {
    const { app } = await setup();
    await app.inject({ method: "PUT", url: "/api/settings", headers: auth, payload: { captureIntervalSec: 45 } });
    expect((await app.inject({ method: "GET", url: "/api/capture-config", headers: auth })).json()).toMatchObject({ captureIntervalSec: 45 });
  });
});

describe("server: play VOD actions", () => {
  it("adjusts a play's VOD offset, validating the value", async () => {
    const { app, now } = await setup({ script: [{ kind: "match", track: { artist: "A", title: "T", songOffsetSec: 20 } }] });
    await app.inject({ method: "POST", url: "/api/clips", headers: clipHeaders(now), payload: pcmBody(1) });
    const [play] = (await app.inject({ method: "GET", url: "/api/plays", headers: auth })).json<{ id: string }[]>();
    const id = play?.id ?? "";
    const ok = await app.inject({ method: "PATCH", url: `/api/plays/${id}`, headers: auth, payload: { vodOffsetAdjustSec: -15 } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ id, vodOffsetAdjustSec: -15 });
    expect((await app.inject({ method: "PATCH", url: `/api/plays/${id}`, headers: auth, payload: { vodOffsetAdjustSec: 99999 } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PATCH", url: "/api/plays/missing", headers: auth, payload: { vodOffsetAdjustSec: 1 } })).statusCode).toBe(404);
  });

  it("recheck answers 409 for a play without a stream", async () => {
    const { app, now } = await setup({ script: [{ kind: "match", track: { artist: "A", title: "T", songOffsetSec: 20 } }] });
    await app.inject({ method: "POST", url: "/api/clips", headers: clipHeaders(now), payload: pcmBody(1) });
    const [play] = (await app.inject({ method: "GET", url: "/api/plays", headers: auth })).json<{ id: string }[]>();
    expect((await app.inject({ method: "POST", url: `/api/plays/${play?.id ?? ""}/vod/recheck`, headers: auth })).statusCode).toBe(409);
  });
});


describe("server: review actions", () => {
  async function withPlay() {
    const ctx = await setup({
      script: [
        { kind: "match", track: { artist: "A", title: "T", album: "Al", songOffsetSec: 20, durationSec: 200 } },
        { kind: "match", track: { artist: "A", title: "T", album: "Al", songOffsetSec: 51, durationSec: 200 } },
      ],
    });
    await ctx.app.inject({ method: "POST", url: "/api/clips", headers: clipHeaders(ctx.now - 31_000), payload: pcmBody(1) });
    await ctx.app.inject({ method: "POST", url: "/api/clips", headers: clipHeaders(ctx.now), payload: pcmBody(1) });
    const [play] = (await ctx.app.inject({ method: "GET", url: "/api/plays", headers: auth })).json<{ id: string; estimatedStart: number }[]>();
    if (!play) throw new Error("no play");
    return { ...ctx, play };
  }
  const get = async (app: Awaited<ReturnType<typeof setup>>["app"], url: string) => (await app.inject({ method: "GET", url, headers: auth })).json<Record<string, unknown>[]>();

  it("edits metadata and start time, keeps the detected values, and the edits survive engine updates", async () => {
    const { app, play, repo } = await withPlay();
    const newStart = play.estimatedStart - 5000;
    const r = await app.inject({ method: "PATCH", url: `/api/plays/${play.id}`, headers: auth, payload: { artist: "Artist Fixed", album: null, durationSec: 210, estimatedStart: newStart } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({
      artist: "Artist Fixed", title: "T", album: null, durationSec: 210, estimatedStart: newStart,
      edited: ["album", "artist", "durationSec", "estimatedStart"],
      detected: { artist: "A", album: "Al", durationSec: 200, estimatedStart: play.estimatedStart },
    });
    // the engine saves the play again (e.g. a later match): edits stay
    const engineState = repo.loadEngineState(Date.now());
    const open = engineState.open[0];
    if (open) repo.upsertPlay(open, {});
    expect((await get(app, "/api/plays"))[0]).toMatchObject({ artist: "Artist Fixed", durationSec: 210 });
  });

  it("reverts an edit with revert", async () => {
    const { app, play } = await withPlay();
    await app.inject({ method: "PATCH", url: `/api/plays/${play.id}`, headers: auth, payload: { artist: "X" } });
    const r = await app.inject({ method: "PATCH", url: `/api/plays/${play.id}`, headers: auth, payload: { revert: ["artist"] } });
    expect(r.json()).toMatchObject({ artist: "A", edited: [] });
  });

  it.each([
    [{ artist: "" }],
    [{ title: "x".repeat(1001) }],
    [{ durationSec: -1 }],
    [{ estimatedStart: "yesterday" }],
    [{ colour: "red" }],
    [{ revert: ["colour"] }],
  ])("rejects an invalid edit %j", async (payload) => {
    const { app, play } = await withPlay();
    expect((await app.inject({ method: "PATCH", url: `/api/plays/${play.id}`, headers: auth, payload })).statusCode).toBe(400);
  });

  it("deletes a play (hidden from lists) and restores it", async () => {
    const { app, play } = await withPlay();
    expect((await app.inject({ method: "DELETE", url: `/api/plays/${play.id}`, headers: auth })).statusCode).toBe(200);
    expect(await get(app, "/api/plays")).toHaveLength(0);
    expect(await get(app, "/api/plays?filter=deleted")).toHaveLength(1);
    expect((await app.inject({ method: "POST", url: `/api/plays/${play.id}/restore`, headers: auth })).statusCode).toBe(200);
    expect(await get(app, "/api/plays")).toHaveLength(1);
    expect((await app.inject({ method: "DELETE", url: "/api/plays/nope", headers: auth })).statusCode).toBe(404);
  });

  it("approves and un-approves, and the filters follow", async () => {
    const { app, play } = await withPlay();
    expect(await get(app, "/api/plays?filter=pending")).toHaveLength(1);
    const a = await app.inject({ method: "POST", url: `/api/plays/${play.id}/approve`, headers: auth });
    expect(a.json()).toMatchObject({ reviewStatus: "approved" });
    expect(await get(app, "/api/plays?filter=pending")).toHaveLength(0);
    expect(await get(app, "/api/plays?filter=approved")).toHaveLength(1);
    const u = await app.inject({ method: "POST", url: `/api/plays/${play.id}/unapprove`, headers: auth });
    expect(u.json()).toMatchObject({ reviewStatus: "pending" });
  });

  it("can approve an unconfirmed play (the reviewer's call), which then leaves the unconfirmed filter", async () => {
    const ctx = await setup({ script: [{ kind: "match", track: { artist: "A", title: "T", songOffsetSec: 20 } }] });
    await ctx.app.inject({ method: "POST", url: "/api/clips", headers: clipHeaders(ctx.now), payload: pcmBody(1) });
    const [play] = await get(ctx.app, "/api/plays?filter=unconfirmed");
    await ctx.app.inject({ method: "POST", url: `/api/plays/${String(play?.id)}/approve`, headers: auth });
    expect(await get(ctx.app, "/api/plays?filter=unconfirmed")).toHaveLength(0);
    expect(await get(ctx.app, "/api/plays?filter=approved")).toHaveLength(1);
  });

  it("shows Last.fm eligibility with a reason", async () => {
    const { app } = await withPlay();
    expect((await get(app, "/api/plays"))[0]).toMatchObject({ eligibility: { eligible: false, reason: expect.stringContaining("needs 100 s") as string } });
  });
});

describe("server: host check and the review page", () => {
  it("refuses requests addressed to another host name (DNS rebinding)", async () => {
    const { app } = await setup();
    const r = await app.inject({ method: "GET", url: "/api/health", headers: { host: "evil.example:8790" } });
    expect(r.statusCode).toBe(403);
    for (const host of ["127.0.0.1:8790", "localhost:8790", "[::1]:8790", "localhost"]) {
      expect((await app.inject({ method: "GET", url: "/api/health", headers: { host } })).statusCode).toBe(200);
    }
  });

  it("serves the page with the pairing token, without needing the token", async () => {
    const { app } = await setup();
    const r = await app.inject({ method: "GET", url: "/" });
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toContain("text/html");
    expect(r.body).toContain(`<meta name="scrobbler-token" content="${TOKEN}">`);
    expect(r.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(r.headers["x-frame-options"]).toBeUndefined();
  });

  it("serves the page's script and refuses paths outside the UI folder", async () => {
    const { app } = await setup();
    const js = await app.inject({ method: "GET", url: "/ui/app.js" });
    expect(js.statusCode).toBe(200);
    expect(js.headers["content-type"]).toContain("javascript");
    expect((await app.inject({ method: "GET", url: "/ui/../package.json" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/ui/%2e%2e/package.json" })).statusCode).toBe(404);
  });
});
