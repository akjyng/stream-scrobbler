import { describe, expect, it } from "vitest";
import type { AudioClip, SettingValue } from "@stream-scrobbler/provider-api";
import { createFakeProvider, type FakeProviderOptions } from "@stream-scrobbler/provider-fake";
import { ProviderHost, type HostOptions } from "../../../src/app/providers/host.js";
import type { LoadedProvider } from "../../../src/app/providers/loader.js";

const T0 = Date.UTC(2026, 11, 14, 12, 0, 0);

function memoryStore(initial: Record<string, Record<string, SettingValue>> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    get: (id: string) => data.get(id) ?? {},
    set: (id: string, s: Record<string, SettingValue>) => void data.set(id, s),
    data,
  };
}

function setup(fakeOpts: FakeProviderOptions = {}, extra: Partial<HostOptions> = {}) {
  const fake = createFakeProvider({ ...fakeOpts, manifest: { limits: { minIntervalSec: 10 }, ...fakeOpts.manifest } });
  const loaded: LoadedProvider[] = [
    { status: "loaded", packageName: "@stream-scrobbler/provider-fake", source: "bundled", provider: fake },
    { status: "failed", packageName: "broken-provider", error: "failed to load: kaboom" },
  ];
  let now = T0;
  const activeChanges: (string | null)[] = [];
  const store = memoryStore();
  const host = new ProviderHost({
    loaded,
    active: fake.manifest.id,
    settingsStore: store,
    env: {},
    fetch: () => Promise.reject(new Error("no network")),
    now: () => now,
    timeoutMs: 30,
    random: () => 0,
    capturePrefs: () => ({ captureIntervalSec: 30 }),
    userDailyCap: () => undefined,
    onActiveChange: (id) => void activeChanges.push(id),
    ...extra,
  });
  const clip = (overrides: Partial<AudioClip> = {}): AudioClip => ({
    pcm: new Int16Array(160), sampleRate: 16000, channels: 1, capturedAt: now, ...overrides,
  });
  return { host, fake, store, clip, activeChanges, advance: (ms: number) => { now += ms; }, at: () => now };
}

const match = { kind: "match", track: { artist: "Artist", title: "Title", songOffsetSec: 42 } } as const;

describe("ProviderHost: recognition", () => {
  it("passes clips to the active provider and returns its result", async () => {
    const { host, fake, clip } = setup({ script: [match] });
    const c = clip();
    expect(await host.recognise(c)).toEqual({ kind: "recognised", providerId: "fake", result: match });
    expect(fake.received).toEqual([c]);
  });

  it("creates the provider instance once and reuses it", async () => {
    const { host, fake, clip, advance } = setup();
    await host.recognise(clip());
    advance(10_000);
    await host.recognise(clip());
    expect(fake.contexts).toHaveLength(1);
  });

  it("skips clips when no provider is active", async () => {
    const { host, clip } = setup({}, { active: null });
    expect(await host.recognise(clip())).toMatchObject({ kind: "skipped", reason: "no-provider" });
    expect(host.captureConfig()).toBeNull();
    expect(host.status()).toMatchObject({ active: null, state: "idle" });
  });

  it("skips clips in a format the provider did not ask for", async () => {
    const { host, fake, clip } = setup();
    expect(await host.recognise(clip({ sampleRate: 44100 }))).toMatchObject({ kind: "skipped", reason: "format-mismatch" });
    expect(fake.received).toHaveLength(0);
  });

  it("enforces the provider's minimum interval without calling it", async () => {
    const { host, fake, clip, advance } = setup();
    await host.recognise(clip());
    advance(5_000);
    expect(await host.recognise(clip())).toMatchObject({ kind: "skipped", reason: "limit", retryAt: T0 + 10_000 });
    expect(fake.received).toHaveLength(1);
  });

  it("enforces the user's daily cap", async () => {
    const { host, clip, advance } = setup({}, { userDailyCap: () => 2 });
    await host.recognise(clip());
    advance(10_000);
    await host.recognise(clip());
    advance(10_000);
    expect(await host.recognise(clip())).toMatchObject({ kind: "skipped", reason: "limit" });
  });

  it("reports a limit that is nearly used up, and whose it is", async () => {
    const { host, clip, advance } = setup({}, { userDailyCap: () => 5 });
    for (let i = 0; i < 4; i++) { expect(host.status().limit).toBeUndefined(); await host.recognise(clip()); advance(10_000); }
    expect(host.status()).toMatchObject({ state: "ready", limit: { used: 4, max: 5, until: null, yours: true } });
    await host.recognise(clip());
    expect(host.status().limit).toMatchObject({ used: 5, until: T0 + 24 * 3_600_000 });
    const own = setup({ manifest: { limits: { minIntervalSec: 10, maxPerDay: 1, billing: "quota" } } }, { userDailyCap: () => 5 });
    await own.host.recognise(own.clip());
    expect(own.host.status().limit).toMatchObject({ max: 1, yours: false });
  });

  it("counts usage per provider for calls actually made", async () => {
    const { host, clip, advance } = setup();
    await host.recognise(clip());
    await host.recognise(clip()); // skipped: interval
    advance(10_000);
    await host.recognise(clip());
    expect(host.list().find((p) => p.packageName === "@stream-scrobbler/provider-fake")?.usage).toEqual({ today: 2, total: 2 });
  });
});

describe("ProviderHost: misbehaving providers", () => {
  it("turns a throw into an unavailable error and pauses", async () => {
    const { host, clip, advance } = setup({ script: [{ throw: "boom" }] });
    const r = await host.recognise(clip());
    expect(r).toMatchObject({ kind: "recognised", result: { kind: "error", reason: "unavailable" } });
    if (r.kind === "recognised" && r.result.kind === "error") expect(r.result.message).toMatch(/boom/);
    advance(10_000);
    expect(await host.recognise(clip())).toMatchObject({ kind: "skipped", reason: "paused" });
    expect(host.status()).toMatchObject({ state: "paused", pause: { reason: "unavailable" } });
    advance(15_000);
    expect((await host.recognise(clip())).kind).toBe("recognised");
  });

  it("times out a hanging provider through the abort signal", async () => {
    const { host, clip } = setup({ script: [{ hang: true }] });
    const r = await host.recognise(clip());
    expect(r).toMatchObject({ kind: "recognised", result: { kind: "error", reason: "unavailable" } });
    if (r.kind === "recognised" && r.result.kind === "error") expect(r.result.message).toMatch(/timed out after 30 ms/);
  });

  it("still times out a provider that ignores the abort signal", async () => {
    const good = createFakeProvider();
    const loaded: LoadedProvider[] = [{
      status: "loaded", packageName: "p", source: "bundled",
      provider: { manifest: good.manifest, create: () => Promise.resolve({ recognise: () => new Promise(() => undefined) }) },
    }];
    const { host, clip } = setup({}, { loaded });
    const r = await host.recognise(clip());
    expect(r).toMatchObject({ kind: "recognised", result: { kind: "error", reason: "unavailable" } });
  });

  it("rejects an invalid result as unavailable", async () => {
    const { host, clip } = setup({ script: [{ kind: "match", track: { artist: "", title: "T" } }] });
    const r = await host.recognise(clip());
    expect(r).toMatchObject({ result: { kind: "error", reason: "unavailable" } });
    if (r.kind === "recognised" && r.result.kind === "error") expect(r.result.message).toMatch(/invalid result: track.artist/);
  });

  it("treats a failing create() as unavailable", async () => {
    const good = createFakeProvider();
    const loaded: LoadedProvider[] = [{
      status: "loaded", packageName: "p", source: "bundled",
      provider: { manifest: good.manifest, create: () => Promise.reject(new Error("cannot start")) },
    }];
    const { host, clip } = setup({}, { loaded });
    const r = await host.recognise(clip());
    expect(r).toMatchObject({ result: { kind: "error", reason: "unavailable" } });
  });

  it("honours a rate limit's retry-after", async () => {
    const { host, clip, advance } = setup({ script: [{ kind: "error", reason: "rate-limited", message: "slow down", retryAfterSec: 60 }] });
    await host.recognise(clip());
    expect(host.status()).toMatchObject({ state: "paused", pause: { reason: "rate-limited", message: "slow down", until: T0 + 60_000 } });
    advance(30_000);
    expect(await host.recognise(clip())).toMatchObject({ kind: "skipped", reason: "paused" });
  });
});

describe("ProviderHost: settings", () => {
  const secretField = { settings: [{ key: "apiToken", label: "API token", required: true, type: "secret" as const }] };

  it("reports a provider with missing required settings as misconfigured", async () => {
    const { host, fake, clip } = setup({ manifest: secretField });
    expect(await host.recognise(clip())).toMatchObject({ kind: "skipped", reason: "misconfigured" });
    expect(host.status()).toMatchObject({ state: "misconfigured" });
    expect(fake.contexts).toHaveLength(0);
  });

  it("creates the instance with saved settings once they are complete", async () => {
    const { host, fake, clip } = setup({ manifest: secretField });
    expect(host.updateSettings("fake", { apiToken: "tok" })).toEqual({ ok: true });
    await host.recognise(clip());
    expect(fake.contexts[0]?.settings).toEqual({ apiToken: "tok" });
  });

  it("prefers environment overrides", async () => {
    const { host, fake, clip } = setup({ manifest: secretField }, { env: { SCROBBLER_PROVIDER_FAKE_API_TOKEN: "env-tok" } });
    await host.recognise(clip());
    expect(fake.contexts[0]?.settings).toEqual({ apiToken: "env-tok" });
  });

  it("rejects invalid settings updates without saving", () => {
    const { host, store } = setup({ manifest: secretField });
    const r = host.updateSettings("fake", { colour: "red" });
    expect(r.ok).toBe(false);
    expect(store.data.size).toBe(0);
  });

  it("after an auth error, a settings change clears the pause and recreates the instance", async () => {
    const { host, fake, clip, advance } = setup({
      manifest: secretField,
      script: [{ kind: "error", reason: "auth", message: "bad token" }],
    });
    host.updateSettings("fake", { apiToken: "wrong" });
    await host.recognise(clip());
    expect(host.status()).toMatchObject({ state: "paused", pause: { reason: "auth" } });
    host.updateSettings("fake", { apiToken: "right" });
    expect(fake.disposed).toBe(1);
    advance(10_000);
    expect(await host.recognise(clip())).toMatchObject({ kind: "recognised", result: { kind: "no-match" } });
    expect(fake.contexts.at(-1)?.settings).toEqual({ apiToken: "right" });
  });

  it("never exposes secret values in the provider list", () => {
    const { host } = setup({ manifest: secretField });
    host.updateSettings("fake", { apiToken: "super-secret" });
    expect(JSON.stringify(host.list())).not.toContain("super-secret");
  });
});

describe("ProviderHost: active provider and listing", () => {
  it("lists loaded and failed providers with what the UI needs", () => {
    const { host } = setup();
    const list = host.list();
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ packageName: "@stream-scrobbler/provider-fake", status: "loaded", id: "fake", active: true, ready: true });
    expect(list[0]?.manifest?.name).toBe("Fake provider");
    expect(list[1]).toMatchObject({ packageName: "broken-provider", status: "failed", error: "failed to load: kaboom", active: false });
  });

  it("switching the active provider disposes the old instance and reports the change", async () => {
    const { host, fake, clip, activeChanges } = setup();
    await host.recognise(clip());
    expect(await host.setActive(null)).toEqual({ ok: true });
    expect(fake.disposed).toBe(1);
    expect(activeChanges).toEqual([null]);
    expect(host.status().active).toBeNull();
  });

  it("refuses to activate an unknown or failed provider", async () => {
    const { host } = setup();
    expect(await host.setActive("nope")).toMatchObject({ ok: false });
    expect(await host.setActive("broken-provider")).toMatchObject({ ok: false });
  });

  it("derives the capture config from the active provider", () => {
    const { host } = setup();
    expect(host.captureConfig()).toEqual({ sampleRate: 16000, channels: 1, clipLengthSec: 10, captureIntervalSec: 30 });
  });
});

describe("ProviderHost: persisted usage", () => {
  it("restores call history from the usage store, so limits survive a restart", async () => {
    const calls: { id: string; at: number }[] = [];
    const usageStore = {
      load: (id: string, now: number) => {
        const log = calls.filter((c) => c.id === id && c.at > now - 86_400_000).map((c) => c.at);
        return { log, total: calls.filter((c) => c.id === id).length };
      },
      record: (id: string, at: number) => void calls.push({ id, at }),
    };
    const first = setup({}, { usageStore, userDailyCap: () => 1 });
    await first.host.recognise(first.clip());
    expect(calls).toHaveLength(1);

    const restarted = setup({}, { usageStore, userDailyCap: () => 1 });
    restarted.advance(60_000);
    expect(await restarted.host.recognise(restarted.clip())).toMatchObject({ kind: "skipped", reason: "limit" });
    expect(restarted.host.list()[0]?.usage).toEqual({ today: 1, total: 1 });
  });
});


describe("ProviderHost.addLoaded (installing while running)", () => {
  it("adds a newly loaded provider, which can then be listed and activated", async () => {
    const { host } = setup();
    const extra = createFakeProvider({ manifest: { id: "extra", name: "Extra" } });
    expect(host.addLoaded({ status: "loaded", packageName: "extra-provider", source: "provider-dir", provider: extra })).toEqual({ ok: true });
    expect(host.list().map((p) => p.packageName)).toContain("extra-provider");
    expect(await host.setActive("extra")).toEqual({ ok: true });
  });

  it("replaces an earlier failed entry for the same package", () => {
    const { host } = setup();
    const fixed = createFakeProvider({ manifest: { id: "fixed" } });
    host.addLoaded({ status: "loaded", packageName: "broken-provider", source: "provider-dir", provider: fixed });
    expect(host.list().filter((p) => p.packageName === "broken-provider")).toMatchObject([{ status: "loaded", id: "fixed" }]);
  });

  it("refuses a provider whose id is already taken", () => {
    const { host, fake } = setup();
    const dup = createFakeProvider({ manifest: { id: fake.manifest.id } });
    expect(host.addLoaded({ status: "loaded", packageName: "dup", source: "provider-dir", provider: dup })).toEqual({
      ok: false, error: `provider id "${fake.manifest.id}" is already used by @stream-scrobbler/provider-fake`,
    });
  });

  it("records a failed load so the page can show why", () => {
    const { host } = setup();
    host.addLoaded({ status: "failed", packageName: "bad", error: "invalid manifest" });
    expect(host.list().find((p) => p.packageName === "bad")).toMatchObject({ status: "failed", error: "invalid manifest" });
  });
});

describe("ProviderHost: covers", () => {
  const track = { artist: "A", title: "T" };
  const signal = new AbortController().signal;

  it("asks the named provider even when none is active, without counting a request", async () => {
    const { host, fake } = setup({}, { active: null });
    expect(await host.findArtwork("fake", track, signal)).toBeUndefined(); // the method is optional
    const asked: unknown[] = [];
    fake.findArtwork = (t) => { asked.push(t); return Promise.resolve("https://lis.tn/x?thumb"); };
    expect(await host.findArtwork("fake", track, signal)).toBe("https://lis.tn/x?thumb");
    expect(await host.findArtwork("gone", track, signal)).toBeUndefined();
    expect(asked).toEqual([track]);
    expect(host.list()[0]?.usage).toEqual({ today: 0, total: 0 });
  });
});
