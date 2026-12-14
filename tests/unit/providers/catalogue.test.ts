import { describe, expect, it } from "vitest";
import { createFakeProvider } from "@stream-scrobbler/provider-fake";
import { LocalCatalogue } from "../../../src/app/providers/catalogue.js";
import type { ProviderConfig } from "../../../src/app/providers/config.js";
import { ProviderHost } from "../../../src/app/providers/host.js";
import type { LoadedProvider } from "../../../src/app/providers/loader.js";

function setup(installResult: { ok: true; version: string } | { ok: false; error: string } = { ok: true, version: "1.0.0" }) {
  let config: ProviderConfig = {
    providers: [],
    active: null,
    available: [{ package: "provider-x", source: "../provider-x", name: "X", description: "free" }],
  };
  const host = new ProviderHost({
    loaded: [], active: null, settingsStore: { get: () => ({}), set: () => undefined }, env: {},
    fetch: () => Promise.reject(new Error("offline")), capturePrefs: () => ({ captureIntervalSec: 30 }), userDailyCap: () => undefined,
  });
  const installed: string[] = [];
  let loadResult: LoadedProvider[] = [
    { status: "loaded", packageName: "provider-x", source: "provider-dir", provider: createFakeProvider({ manifest: { id: "x" } }) },
  ];
  const catalogue = new LocalCatalogue({
    dataDir: "/data",
    host,
    getConfig: () => config,
    saveConfig: (c) => {
      config = c;
    },
    install: (entry) => {
      installed.push(entry.package);
      return Promise.resolve(installResult);
    },
    load: () => Promise.resolve(loadResult),
  });
  return { catalogue, host, installed, config: () => config, setLoad: (l: LoadedProvider[]) => (loadResult = l) };
}

describe("LocalCatalogue", () => {
  it("lists available providers with whether they're installed", async () => {
    const { catalogue } = setup();
    expect(catalogue.available()).toEqual([{ package: "provider-x", name: "X", description: "free", installed: false }]);
    await catalogue.install("provider-x");
    expect(catalogue.available()[0]?.installed).toBe(true);
  });

  it("installs, saves the package to providers.json and loads it straight away", async () => {
    const { catalogue, host, installed, config } = setup();
    expect(await catalogue.install("provider-x")).toEqual({ ok: true, id: "x" });
    expect(installed).toEqual(["provider-x"]);
    expect(config().providers).toEqual(["provider-x"]);
    expect(host.list().map((p) => p.id)).toEqual(["x"]);
  });

  it("only installs packages listed as available", async () => {
    const { catalogue, installed } = setup();
    expect(await catalogue.install("evil")).toEqual({ ok: false, error: '"evil" isn\'t listed as available in providers.json' });
    expect(installed).toEqual([]);
  });

  it("reports install failures without changing providers.json", async () => {
    const { catalogue, config } = setup({ ok: false, error: "npm install failed: boom" });
    expect(await catalogue.install("provider-x")).toEqual({ ok: false, error: "npm install failed: boom" });
    expect(config().providers).toEqual([]);
  });

  it("reports a provider that installed but failed to load", async () => {
    const { catalogue, setLoad, host } = setup();
    setLoad([{ status: "failed", packageName: "provider-x", error: "invalid manifest: id missing" }]);
    expect(await catalogue.install("provider-x")).toEqual({ ok: false, error: "installed, but it failed to load: invalid manifest: id missing" });
    expect(host.list()[0]).toMatchObject({ status: "failed" });
  });

  it("asks for a restart to load a new version of a provider that's already loaded", async () => {
    const { catalogue } = setup();
    await catalogue.install("provider-x");
    expect(await catalogue.install("provider-x")).toEqual({ ok: true, id: "x", note: "Reinstalled: restart the app to load the new version." });
  });

  it("runs one install at a time", async () => {
    const { catalogue, installed } = setup();
    const [a, b] = await Promise.all([catalogue.install("provider-x"), catalogue.install("provider-x")]);
    expect(a.ok && b.ok).toBe(true);
    expect(installed).toEqual(["provider-x", "provider-x"]);
  });
});
