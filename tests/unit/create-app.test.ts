import { existsSync, lstatSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp, type App } from "../../src/app/create-app.js";

let dir: string;
let apps: App[] = [];
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "scrobbler-app-")); });
afterEach(async () => {
  for (const a of apps) await a.close();
  apps = [];
  await rm(dir, { recursive: true, force: true });
});

async function start(env: Record<string, string> = {}): Promise<App> {
  const app = await createApp({ port: 0, dataDir: dir, dbPath: join(dir, "scrobbler.db"), extensionId: undefined }, { env, fetch: () => Promise.reject(new Error("offline")) });
  apps.push(app);
  return app;
}

describe("createApp", () => {
  it("creates the provider directory, a default provider config and a pairing token", async () => {
    const app = await start();
    expect(JSON.parse(await readFile(join(dir, "providers.json"), "utf8"))).toEqual({ providers: [], active: null });
    // Built-in providers load without being listed.
    expect(app.host.list().map((p) => [p.packageName, p.status])).toEqual([["@stream-scrobbler/provider-audd", "loaded"]]);
    expect(JSON.parse(await readFile(join(dir, "providers", "package.json"), "utf8"))).toMatchObject({ private: true });
    expect(app.pairingToken).toMatch(/^[A-Za-z0-9_-]{32,}$/);
  });

  it("keeps the pairing token across restarts", async () => {
    const first = await start();
    await first.close();
    apps = [];
    const second = await start();
    expect(second.pairingToken).toBe(first.pairingToken);
  });

  it("loads providers listed in the config and activates the configured one", async () => {
    await writeFile(join(dir, "providers.json"), JSON.stringify({ providers: ["@stream-scrobbler/provider-fake"], active: "fake" }));
    const app = await start();
    expect(app.host.status()).toMatchObject({ active: "fake", state: "ready" });
  });

  it("saves the active provider back to the config file when it changes", async () => {
    await writeFile(join(dir, "providers.json"), JSON.stringify({ providers: ["@stream-scrobbler/provider-fake"], active: "fake" }));
    const app = await start();
    await app.host.setActive(null);
    expect(JSON.parse(await readFile(join(dir, "providers.json"), "utf8"))).toEqual({ providers: ["@stream-scrobbler/provider-fake"], active: null });
  });

  it("refuses to start with an invalid provider config, naming the file", async () => {
    await writeFile(join(dir, "providers.json"), '{"providers": ["/abs/path"]}');
    await expect(start()).rejects.toThrow(/providers\.json/);
  });

  it.each([
    [{}, false],
    [{ LASTFM_API_KEY: "your-lastfm-api-key", LASTFM_SHARED_SECRET: "your-lastfm-shared-secret" }, false],
    [{ LASTFM_API_KEY: "k", LASTFM_SHARED_SECRET: "s" }, true],
    [{ LASTFM_API_KEY: "k", LASTFM_API_SECRET: "s" }, true],
  ])("reads Last.fm credentials from the environment (%j → configured %s)", async (env, configured) => {
    const app = await start(env);
    const address = await app.listen();
    const res = await fetch(`${address}/api/lastfm`, { headers: { "x-scrobbler-token": app.pairingToken } });
    expect(await res.json()).toMatchObject({ configured });
  });

  it("takes API keys from the settings page, checks them and uses them at once", async () => {
    const asked: string[] = [];
    const reply = (body: object, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
    const app = await createApp({ port: 0, dataDir: dir, dbPath: join(dir, "scrobbler.db"), extensionId: undefined }, {
      env: {},
      fetch: (input, init) => {
        const url = input instanceof Request ? input.url : input.toString();
        asked.push(new URL(url).hostname);
        if (url.includes("audioscrobbler")) {
          const good = new URLSearchParams(init?.body as string).get("api_key")?.startsWith("good") === true;
          return good ? reply({ token: "t" }) : reply({ error: 10, message: "Invalid API key" }, 403);
        }
        if (url.includes("id.twitch.tv")) return reply({ access_token: "a", expires_in: 3600 });
        return reply({ data: [] });
      },
    });
    apps.push(app);
    const address = await app.listen();
    const call = async (method: string, path: string, body?: object) => {
      const res = await fetch(`${address}${path}`, {
        method,
        headers: { "x-scrobbler-token": app.pairingToken, ...(body && { "content-type": "application/json" }) },
        ...(body && { body: JSON.stringify(body) }),
      });
      return { status: res.status, text: await res.text() };
    };

    expect((await call("PUT", "/api/keys/lastfm", { id: "bad", secret: "s3cret" })).status).toBe(400);
    expect(app.lastfm.status().configured).toBe(false);
    expect((await call("PUT", "/api/keys/lastfm", { id: " good ", secret: "s3cret" })).status).toBe(200);
    expect(app.lastfm.status().configured).toBe(true);
    expect((await call("GET", "/api/keys")).text).toBe('{"lastfm":{"source":"stored"},"twitch":{"source":"unset"}}');

    app.host.updateSettings("audd", { apiToken: "t" });
    await app.host.setActive("audd");
    const config = async () => (await call("GET", "/api/capture-config?channel=chan")).text;
    expect(await config()).not.toContain('"live"');
    expect((await call("PUT", "/api/keys/twitch", { id: "c", secret: "d" })).status).toBe(200);
    expect(await config()).toContain('"live":false');
    expect(asked).toContain("api.twitch.tv");

    // A session belongs to the key it was made with.
    app.repo.setKv("lastfm.session", JSON.stringify({ name: "me", key: "SK" }));
    await call("PUT", "/api/keys/lastfm", { id: "good", secret: "other" });
    expect(app.lastfm.status().connected).toBe(true);
    await call("PUT", "/api/keys/lastfm", { id: "good2", secret: "other" });
    expect(app.lastfm.status().connected).toBe(false);
    expect((await call("DELETE", "/api/keys/lastfm")).status).toBe(200);
    expect(app.lastfm.status().configured).toBe(false);
    expect((await call("PUT", "/api/keys/other", { id: "a", secret: "b" })).status).toBe(404);
    expect((await call("PUT", "/api/keys/lastfm", { id: "a b", secret: "b" })).status).toBe(400);
  });

  it("installs a provider listed as available from a local folder, with real npm, and loads it", async () => {
    const src = join(dir, "..", `${dir.split("/").pop() ?? "x"}-provider`);
    await mkdir(src, { recursive: true });
    await writeFile(join(src, "package.json"), JSON.stringify({ name: "scrobbler-provider-local", version: "0.1.0", type: "module", main: "index.js",
      scripts: { postinstall: "node -e \"require('fs').writeFileSync('SCRIPT_RAN','')\"" } }));
    await writeFile(join(src, "index.js"), `export default {
  manifest: { id: "local", name: "Local test provider", version: "0.1.0", apiVersion: 1, description: "test", official: false,
    audio: { sampleRate: 16000, channels: 1, clipLengthSec: { min: 1, max: 20, default: 10 } },
    limits: { minIntervalSec: 0, billing: "free" }, settings: [], capabilities: { songOffset: true, duration: false } },
  create: () => ({ recognise: () => Promise.resolve({ kind: "no-match" }) }),
};\n`);
    await writeFile(join(dir, "providers.json"), JSON.stringify({ providers: [], active: null, available: [{ package: "scrobbler-provider-local", source: src }] }));
    try {
      const app = await start();
      const address = await app.listen();
      const headers = { "x-scrobbler-token": app.pairingToken, "content-type": "application/json" };
      const res = await fetch(`${address}/api/providers/install`, { method: "POST", headers, body: JSON.stringify({ package: "scrobbler-provider-local" }) });
      expect(await res.json()).toEqual({ ok: true, id: "local" });
      expect(app.host.list().find((p) => p.id === "local")).toMatchObject({ status: "loaded", source: "provider-dir" });
      expect((JSON.parse(await readFile(join(dir, "providers.json"), "utf8")) as { providers: string[] }).providers).toEqual(["scrobbler-provider-local"]);
      // A copy, not a link, and install scripts did not run.
      const installed = join(dir, "providers", "node_modules", "scrobbler-provider-local");
      expect(lstatSync(installed).isSymbolicLink()).toBe(false);
      expect(existsSync(join(installed, "SCRIPT_RAN"))).toBe(false);
      expect(existsSync(join(src, "SCRIPT_RAN"))).toBe(false);
      expect(await app.host.setActive("local")).toEqual({ ok: true });
    } finally {
      await rm(src, { recursive: true, force: true });
    }
  }, 60_000);

  it("serves the API on the given port", async () => {
    const app = await start();
    const address = await app.listen();
    const res = await fetch(`${address}/api/health`);
    expect(res.status).toBe(200);
  });
});
