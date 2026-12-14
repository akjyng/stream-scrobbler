import { afterEach, describe, expect, it } from "vitest";
import { createFakeProvider } from "@stream-scrobbler/provider-fake";
import { openDatabase } from "../../src/app/db/database.js";
import { Repository } from "../../src/app/db/repository.js";
import { RecognitionPipeline } from "../../src/app/pipeline.js";
import { ProviderHost } from "../../src/app/providers/host.js";
import { buildServer, type ProviderCatalogue } from "../../src/app/server.js";
import { DEFAULT_PLAY_SETTINGS } from "../../src/core/plays.js";

const TOKEN = "t".repeat(32);
const auth = { "x-scrobbler-token": TOKEN };
let close: (() => Promise<unknown>) | undefined;
afterEach(async () => {
  await close?.();
});

async function setup(catalogue?: ProviderCatalogue) {
  const repo = new Repository(openDatabase(":memory:"));
  const host = new ProviderHost({
    loaded: [{ status: "loaded", packageName: "@stream-scrobbler/provider-fake", source: "bundled", provider: createFakeProvider() }],
    active: null, settingsStore: repo.providerSettings, usageStore: repo.usageStore, env: {},
    fetch: () => Promise.reject(new Error("offline")), capturePrefs: () => ({ captureIntervalSec: 30 }), userDailyCap: () => undefined,
  });
  const pipeline = new RecognitionPipeline({ repo, host, durations: { lookup: () => Promise.resolve(undefined) }, playSettings: () => DEFAULT_PLAY_SETTINGS });
  const app = await buildServer({ repo, host, pipeline, pairingToken: TOKEN, isAllowedOrigin: () => false, version: "test", ...(catalogue && { catalogue }) });
  close = () => app.close();
  return app;
}

describe("server: installing available providers", () => {
  const installs: string[] = [];
  const catalogue: ProviderCatalogue = {
    available: () => [{ package: "provider-x", name: "X", description: "free", installed: false }],
    install: (pkg) => {
      installs.push(pkg);
      return Promise.resolve(pkg === "provider-x" ? { ok: true as const, id: "x" } : { ok: false as const, error: `"${pkg}" isn't listed as available` });
    },
  };

  it("lists providers available to install (token required)", async () => {
    const app = await setup(catalogue);
    expect((await app.inject({ method: "GET", url: "/api/providers/available" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/providers/available", headers: auth })).json()).toEqual([
      { package: "provider-x", name: "X", description: "free", installed: false },
    ]);
  });

  it("installs a listed provider", async () => {
    const app = await setup(catalogue);
    const r = await app.inject({ method: "POST", url: "/api/providers/install", headers: auth, payload: { package: "provider-x" } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ ok: true, id: "x" });
    expect(installs).toContain("provider-x");
  });

  it("refuses anything not listed, and malformed requests", async () => {
    const app = await setup(catalogue);
    const r = await app.inject({ method: "POST", url: "/api/providers/install", headers: auth, payload: { package: "evil" } });
    expect(r.statusCode).toBe(400);
    expect(r.json<{ error: string }>().error).toContain("isn't listed");
    expect((await app.inject({ method: "POST", url: "/api/providers/install", headers: auth, payload: { package: "x", source: "/tmp" } })).statusCode).toBe(400);
  });

  it("returns an empty list and refuses installs when there is no catalogue", async () => {
    const app = await setup();
    expect((await app.inject({ method: "GET", url: "/api/providers/available", headers: auth })).json()).toEqual([]);
    expect((await app.inject({ method: "POST", url: "/api/providers/install", headers: auth, payload: { package: "x" } })).statusCode).toBe(400);
  });
});
