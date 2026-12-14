import { afterEach, describe, expect, it } from "vitest";
import { createFakeProvider } from "@stream-scrobbler/provider-fake";
import { openDatabase } from "../../src/app/db/database.js";
import { Repository } from "../../src/app/db/repository.js";
import { LastfmService, type LastfmApi } from "../../src/app/lastfm/service.js";
import { RecognitionPipeline } from "../../src/app/pipeline.js";
import { ProviderHost } from "../../src/app/providers/host.js";
import { buildServer } from "../../src/app/server.js";
import { DEFAULT_PLAY_SETTINGS, type Play } from "../../src/core/plays.js";

const TOKEN = "t".repeat(32);
const auth = { "x-scrobbler-token": TOKEN };
let close: (() => Promise<unknown>) | undefined;
afterEach(async () => {
  await close?.();
});

const api: LastfmApi = {
  authUrl: (cb) => `https://www.last.fm/api/auth/?api_key=K&cb=${encodeURIComponent(cb)}`,
  getSession: (token) => (token === "good" ? Promise.resolve({ name: "<b>listener</b>", key: "SK" }) : Promise.reject(new Error("Last.fm error 14: Unauthorized Token"))),
  scrobble: (_sk, items) => Promise.resolve(items.map((i) => ({ id: i.id, outcome: "accepted" as const }))),
};

async function setup(configured = true) {
  const repo = new Repository(openDatabase(":memory:"));
  const host = new ProviderHost({
    loaded: [{ status: "loaded", packageName: "@stream-scrobbler/provider-fake", source: "bundled", provider: createFakeProvider() }],
    active: "fake", settingsStore: repo.providerSettings, usageStore: repo.usageStore, env: {},
    fetch: () => Promise.reject(new Error("offline")), capturePrefs: () => ({ captureIntervalSec: 30 }), userDailyCap: () => undefined,
  });
  const pipeline = new RecognitionPipeline({ repo, host, durations: { lookup: () => Promise.resolve(undefined) }, playSettings: () => DEFAULT_PLAY_SETTINGS });
  let n = 0;
  const lastfm = new LastfmService({ repo, api: configured ? api : undefined, newState: () => `s${String(++n)}` });
  const app = await buildServer({ repo, host, pipeline, pairingToken: TOKEN, isAllowedOrigin: () => false, version: "test", lastfm });
  close = () => app.close();
  return { app, repo };
}

describe("server: Last.fm", () => {
  it("reports the connection status (token required)", async () => {
    const { app } = await setup();
    expect((await app.inject({ method: "GET", url: "/api/lastfm" })).statusCode).toBe(401);
    const r = await app.inject({ method: "GET", url: "/api/lastfm", headers: auth });
    expect(r.json()).toMatchObject({ configured: true, connected: false, user: null });
  });

  it("connects: returns the Last.fm URL with a callback to the address the app was reached at", async () => {
    const { app } = await setup();
    const r = await app.inject({ method: "POST", url: "/api/lastfm/connect", headers: { ...auth, host: "localhost:8790" } });
    const cb = new URL(r.json<{ url: string }>().url).searchParams.get("cb");
    expect(cb).toBe("http://localhost:8790/lastfm/callback?state=s1");
  });

  it("completes sign-in at the callback without the pairing token, and escapes the user name", async () => {
    const { app } = await setup();
    await app.inject({ method: "POST", url: "/api/lastfm/connect", headers: auth });
    const r = await app.inject({ method: "GET", url: "/lastfm/callback?state=s1&token=good" });
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toContain("text/html");
    expect(r.body).toContain("&lt;b&gt;listener&lt;/b&gt;");
    expect(r.body).not.toContain("<b>listener</b>");
    expect((await app.inject({ method: "GET", url: "/api/lastfm", headers: auth })).json()).toMatchObject({ connected: true });
  });

  it("shows an error page for a bad state, a failed session or missing parameters", async () => {
    const { app } = await setup();
    await app.inject({ method: "POST", url: "/api/lastfm/connect", headers: auth });
    const bad = await app.inject({ method: "GET", url: "/lastfm/callback?state=nope&token=good" });
    expect(bad.statusCode).toBe(400);
    expect(bad.body).toContain("Start again from Settings");
    const failed = await app.inject({ method: "GET", url: "/lastfm/callback?state=s1&token=bad" });
    expect(failed.statusCode).toBe(400);
    expect(failed.body).toContain("Unauthorized Token");
    expect((await app.inject({ method: "GET", url: "/lastfm/callback" })).statusCode).toBe(400);
  });

  it("refuses to connect when Last.fm isn't configured", async () => {
    const { app } = await setup(false);
    const r = await app.inject({ method: "POST", url: "/api/lastfm/connect", headers: auth });
    expect(r.statusCode).toBe(409);
    expect(r.json<{ error: string }>().error).toMatch(/LASTFM_API_KEY/);
  });

  it("scrobbles approved plays and disconnects", async () => {
    const { app, repo } = await setup();
    repo.setKv("lastfm.session", JSON.stringify({ name: "x", key: "SK" }));
    const start = Date.now() - 600_000;
    const p: Play = {
      id: "a", songKey: "t:a", providerId: "fake", track: { artist: "A", title: "T", durationSec: 200 },
      observationIds: ["o"], impliedStarts: [start], estimatedStart: start, startApproximate: false,
      detectedAt: start, heardFrom: start, heardUntil: start + 190_000, lastMatchAt: start, confirmed: true, closed: true, ignoreDuration: false,
    };
    repo.upsertPlay(p, {});
    repo.setReviewStatus("a", "approved", ["pending"]);
    const r = await app.inject({ method: "POST", url: "/api/lastfm/scrobble", headers: auth });
    expect(r.json()).toMatchObject({ sent: 1, scrobbled: 1 });
    expect(repo.getPlay("a")?.reviewStatus).toBe("scrobbled");
    await app.inject({ method: "POST", url: "/api/lastfm/disconnect", headers: auth });
    expect((await app.inject({ method: "GET", url: "/api/lastfm", headers: auth })).json()).toMatchObject({ connected: false });
  });

  it("lets a rejected play be moved back to review", async () => {
    const { app, repo } = await setup();
    const start = Date.now() - 600_000;
    repo.upsertPlay({
      id: "a", songKey: "t:a", providerId: "fake", track: { artist: "A", title: "T", durationSec: 200 },
      observationIds: ["o"], impliedStarts: [start], estimatedStart: start, startApproximate: false,
      detectedAt: start, heardFrom: start, heardUntil: start + 190_000, lastMatchAt: start, confirmed: true, closed: true, ignoreDuration: false,
    }, {});
    repo.setReviewStatus("a", "approved", ["pending"]);
    repo.setScrobbleResult("a", "rejected", "Last.fm ignored it");
    expect((await app.inject({ method: "POST", url: "/api/plays/a/unapprove", headers: auth })).statusCode).toBe(200);
    expect(repo.getPlay("a")).toMatchObject({ reviewStatus: "pending", reviewNote: null });
  });
});
