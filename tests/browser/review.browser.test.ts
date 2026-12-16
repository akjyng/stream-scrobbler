/**
 * Browser tests for the review page: a real app on a random port, seeded plays, and headless
 * Chromium (Playwright) using the page like a person would. Run with `npm run test:browser`
 * (needs `npx playwright install chromium` once).
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createFakeProvider } from "@stream-scrobbler/provider-fake";
import { openDatabase } from "../../src/app/db/database.js";
import { Repository } from "../../src/app/db/repository.js";
import { RecognitionPipeline } from "../../src/app/pipeline.js";
import { ProviderHost } from "../../src/app/providers/host.js";
import { buildServer } from "../../src/app/server.js";
import { originChecker } from "../../src/app/config.js";
import { LastfmService, type LastfmApi } from "../../src/app/lastfm/service.js";
import type { ScrobbleItem } from "../../src/core/lastfm.js";
import { ServiceKeys } from "../../src/app/service-keys.js";
import { loadAppSettings } from "../../src/app/app-settings.js";
import { DEFAULT_PLAY_SETTINGS, type Play } from "../../src/core/plays.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const NOW = Date.now();

function play(id: string, overrides: Partial<Play> = {}): Play {
  const start = NOW - 10 * 60_000;
  return {
    id, songKey: `t:${id}`, providerId: "fake",
    track: { artist: "Daft Punk", title: `Song ${id}`, album: "Discovery", durationSec: 200 },
    observationIds: ["o1", "o2", "o3"], impliedStarts: [start], estimatedStart: start, startApproximate: false,
    detectedAt: start + 30_000, heardFrom: start + 30_000, heardUntil: start + 190_000, lastMatchAt: start + 180_000,
    confirmed: true, closed: true, closedReason: "duration", closedAt: start + 210_000, ignoreDuration: false,
    ...overrides,
  };
}

let browser: Browser;
let page: Page | undefined;
let repo: Repository;
let host: ProviderHost;
let baseUrl: string;
let close: (() => Promise<void>) | undefined;
let latestVersion: string | null = null;
let dailyCap: number | undefined;
let scrobbled: ScrobbleItem[] = [];
const fakeLastfm: LastfmApi = {
  authUrl: (cb) => `https://www.last.fm/api/auth/?api_key=K&cb=${encodeURIComponent(cb)}`,
  getSession: () => Promise.resolve({ name: "listener", key: "SK" }),
  scrobble: (_sk, items) => {
    scrobbled.push(...items);
    return Promise.resolve(items.map((i) => ({ id: i.id, outcome: "accepted" as const })));
  },
};

beforeAll(async () => {
  execFileSync("node", ["scripts/build-ui.mjs"], { cwd: ROOT });
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser.close();
});

beforeEach(async () => {
  await close?.();
  repo = new Repository(openDatabase(":memory:"));
  const fake = createFakeProvider({
    manifest: {
      name: "Fake provider",
      settings: [
        { key: "apiToken", label: "API token", required: true, type: "secret" },
        { key: "region", label: "Region", required: false, type: "string", default: "us" },
        { key: "clip", label: "Clip length", required: false, type: "number", min: 3, max: 12, default: 8 },
        { key: "fast", label: "Fast mode", required: false, type: "boolean" },
        { key: "quality", label: "Quality", required: true, type: "select", options: [{ value: "lo", label: "Low" }, { value: "hi", label: "High" }], default: "lo" },
      ],
    },
  });
  host = new ProviderHost({
    loaded: [{ status: "loaded", packageName: "@stream-scrobbler/provider-fake", source: "bundled", provider: fake }],
    active: "fake", settingsStore: repo.providerSettings, usageStore: repo.usageStore, env: {},
    fetch: () => Promise.reject(new Error("offline")),
    capturePrefs: () => ({ captureIntervalSec: loadAppSettings(repo).captureIntervalSec }), userDailyCap: () => dailyCap,
  });
  const pipeline = new RecognitionPipeline({ repo, host, durations: { lookup: () => Promise.resolve(undefined) }, playSettings: () => DEFAULT_PLAY_SETTINGS });
  // The port is only known after listen; the page's own origin must be allowed, as in the real app.
  let isAllowedOrigin: (origin: string) => boolean = () => false;
  scrobbled = [];
  const lastfm = new LastfmService({ repo, api: fakeLastfm, newState: () => "browser-state" });
  let installed = false;
  const catalogue = {
    available: () => [{ package: "scrobbler-provider-extra", name: "Extra provider", description: "Free, for tests", installed }],
    install: () => {
      installed = true;
      host.addLoaded({ status: "loaded", packageName: "scrobbler-provider-extra", source: "provider-dir", provider: createFakeProvider({ manifest: { id: "extra", name: "Extra provider", official: false } }) });
      return Promise.resolve({ ok: true as const, id: "extra" });
    },
  };
  const keys = new ServiceKeys({ env: {}, repo, onChange: () => undefined, check: (_s, k) => Promise.resolve(k.id === "wrong" ? "refused" : "ok") });
  const app = await buildServer({ repo, keys, updates: { status: () => ({ current: "0.2.0", latest: latestVersion, url: "https://example.com/release" }) }, host, pipeline, pairingToken: "browser-test-token", isAllowedOrigin: (o) => isAllowedOrigin(o), version: "test", lastfm, catalogue, artwork: { get: (p) => (p.title === "Song a" ? "https://is1-ssl.mzstatic.com/a.jpg" : null) } });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  isAllowedOrigin = originChecker({ port, extensionId: undefined });
  baseUrl = `http://127.0.0.1:${String(port)}`;
  close = async () => {
    await app.close();
  };

  const stream = { id: "s1", userId: "u1", login: "chan", startedAt: NOW - 3_600_000 };
  repo.upsertPlay(play("a"), { channel: "chan", stream });
  repo.upsertPlay(play("b", { estimatedStart: NOW - 5 * 60_000 }), { channel: "chan" });
  repo.upsertPlay(play("c", { confirmed: false, observationIds: ["o9"], estimatedStart: NOW - 2 * 60_000 }), { channel: "chan" });
  repo.setVod({ streamId: "s1", userId: "u1", videoId: "777", status: "found", attempts: 1, checkedAt: NOW });

  await page?.close();
  page = await browser.newPage();
  await page.route("https://*.mzstatic.com/**", (route) => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"/>' }));
  await page.goto(baseUrl);
});

afterAll(async () => {
  await close?.();
});

function ui(): Page {
  if (!page) throw new Error("no page");
  return page;
}
const row = (title: string) => ui().getByRole("listitem", { name: `Daft Punk – ${title}` });

describe("review page: plays", () => {
  it("lists confirmed plays to review, with eligibility and the VOD link", async () => {
    await expect.poll(() => row("Song a").count()).toBe(1);
    expect(await row("Song b").count()).toBe(1);
    expect(await row("Song c").count()).toBe(0);
    await expect.poll(() => row("Song a").textContent()).toContain("Can scrobble");
    const link = row("Song a").getByRole("link", { name: /VOD at/ });
    expect(await link.getAttribute("href")).toMatch(/^https:\/\/www\.twitch\.tv\/videos\/777\?t=/);
    expect(await row("Song b").textContent()).toContain("no stream data");
  });

  it("shows the cover, or a placeholder, and hides covers, channel and note on request", async () => {
    await expect.poll(() => row("Song a").locator("img.cover, .cover.none").count()).toBe(1);
    await expect.poll(() => row("Song b").locator(".cover.none").count()).toBe(1);
    const group = ui().getByRole("heading", { name: /^chan · .*live from/ });
    expect(await group.count()).toBe(1); // the channel is in the heading
    expect(await row("Song a").locator(".channel").count()).toBe(0);
    expect(await row("Song a").textContent()).toContain("music may be silent");

    await ui().getByRole("button", { name: "Settings" }).click();
    await ui().getByRole("checkbox", { name: /Group by stream/ }).uncheck();
    await ui().getByRole("button", { name: "Plays" }).click();
    await expect.poll(() => row("Song a").locator(".channel").textContent()).toContain("chan");
    expect(await group.count()).toBe(0);
    await ui().getByRole("button", { name: "Settings" }).click();
    for (const name of [/Album covers/, /Twitch channel/, /Music may be silent/]) await ui().getByRole("checkbox", { name }).uncheck();
    await expect.poll(() => loadAppSettings(repo)).toMatchObject({ showArtwork: false, showChannel: false, showVodNote: false });
    await ui().getByRole("button", { name: "Plays" }).click();
    await expect.poll(() => row("Song a").locator(".cover").count()).toBe(0);
    expect(await row("Song a").locator(".channel").count()).toBe(0);
    expect(await row("Song a").textContent()).not.toContain("music may be silent");
    expect(await row("Song a").getByRole("link", { name: /VOD at/ }).getAttribute("title")).toContain("may be silent");
  });

  it("can hide the stream time and VOD link", async () => {
    await expect.poll(() => row("Song a").getByRole("link", { name: /VOD at/ }).count()).toBe(1);
    await ui().getByRole("button", { name: "Settings" }).click();
    await ui().getByRole("checkbox", { name: /Show stream time and VOD link/ }).uncheck();
    await expect.poll(() => loadAppSettings(repo).showStreamDetails).toBe(false);
    await ui().getByRole("button", { name: "Plays" }).click();
    await expect.poll(() => row("Song a").count()).toBe(1);
    await expect.poll(() => row("Song a").getByRole("link", { name: /VOD at/ }).count()).toBe(0);
    expect(await row("Song a").getByTitle("Time into the broadcast").count()).toBe(0);
    expect(await row("Song b").textContent()).not.toContain("no stream data");
  });

  it("has a switch for automatic scrobbling, off at first", async () => {
    repo.setKv("lastfm.session", JSON.stringify({ name: "listener", key: "SK" }));
    await ui().getByRole("button", { name: "Settings" }).click();
    const auto = ui().getByRole("checkbox", { name: /Scrobble approved songs automatically/ });
    expect(await auto.isChecked()).toBe(false);
    await auto.check();
    await expect.poll(() => loadAppSettings(repo).autoScrobble).toBe(true);
    await ui().getByRole("button", { name: "Plays" }).click();
    await ui().getByRole("button", { name: "Approved" }).click();
    await expect.poll(() => ui().getByText(/sent automatically/).count()).toBe(1);
    expect(await ui().getByRole("button", { name: "Scrobble now" }).count()).toBe(1);
  });

  it("saves API keys, refusing wrong ones, and never shows them again", async () => {
    await ui().getByRole("button", { name: "Settings" }).click();
    const form = ui().getByRole("form", { name: "Twitch keys" });
    await form.getByLabel("Client ID").fill("wrong");
    await form.getByLabel("Client secret").fill("topsecret");
    await form.getByRole("button", { name: "Save Twitch keys" }).click();
    await expect.poll(() => ui().getByRole("alert").textContent()).toContain("doesn't accept these keys");
    await form.getByLabel("Client ID").fill("right");
    await form.getByRole("button", { name: "Save Twitch keys" }).click();
    await expect.poll(() => ui().getByRole("button", { name: "Change Twitch keys" }).count()).toBe(1);
    expect(repo.getKv("keys.twitch")).toContain("topsecret");
    expect(await ui().content()).not.toContain("topsecret");
    await ui().getByRole("button", { name: "Remove Twitch keys" }).click();
    await expect.poll(() => form.count()).toBe(1);
    expect(repo.getKv("keys.twitch")).toBe("");
  });

  it("downloads a backup and restores it", async () => {
    await ui().getByRole("button", { name: "Settings" }).click();
    const save = async (name: string) => {
      const [file] = await Promise.all([ui().waitForEvent("download"), ui().getByRole("button", { name }).click()]);
      return { name: file.suggestedFilename(), path: await file.path() };
    };
    expect((await save("Export CSV")).name).toMatch(/^livestream-scrobbler-\d{4}-\d\d-\d\d\.csv$/);
    const backup = await save("Download backup");
    expect(backup.name).toMatch(/\.json$/);
    const text = readFileSync(backup.path, "utf8").replace('"id":"a"', '"id":"lost"');
    const restore = ui().getByLabel("Restore a backup");
    await restore.setInputFiles({ name: "b.json", mimeType: "application/json", buffer: Buffer.from(text) });
    await expect.poll(() => ui().getByText("1 song restored, 2 already here.").count()).toBe(1);
    expect(repo.getPlay("lost")?.title).toBe("Song a");
    await restore.setInputFiles({ name: "b.json", mimeType: "application/json", buffer: Buffer.from("nonsense") });
    await expect.poll(() => ui().getByRole("alert").textContent()).toContain("isn't a Livestream Scrobbler backup");
  });

  it("warns before and at the daily request limit", async () => {
    repo.providerSettings.set("fake", { apiToken: "t" });
    dailyCap = 2;
    const config = host.captureConfig();
    if (!config) throw new Error("no config");
    const clip = { pcm: new Int16Array(160), sampleRate: config.sampleRate, channels: config.channels, capturedAt: NOW };
    await host.recognise(clip);
    await host.recognise(clip);
    await ui().reload();
    await expect.poll(() => ui().getByText(/Not recognising songs: fake has used all 2 requests/).count()).toBe(1);
    dailyCap = undefined;
    await ui().reload();
    await expect.poll(() => row("Song a").count()).toBe(1);
    expect(await ui().getByText(/Not recognising songs/).count()).toBe(0);
  });

  it("says when there is a new version, until that one is skipped", async () => {
    const notice = ui().getByText(/Version .* is available/);
    expect(await notice.count()).toBe(0);
    latestVersion = "0.3.0";
    await ui().reload();
    await expect.poll(() => notice.textContent()).toContain("Version 0.3.0 is available (you have 0.2.0)");
    await ui().getByRole("button", { name: "skip this version" }).click();
    await ui().reload();
    await expect.poll(() => row("Song a").count()).toBe(1);
    expect(await notice.count()).toBe(0);
    latestVersion = "0.4.0";
    await ui().reload();
    await expect.poll(() => notice.count()).toBe(1);
    latestVersion = null;
  });

  it("can keep quiet about songs that will scrobble, but not about ones that won't", async () => {
    const short = NOW - 10 * 60_000;
    repo.upsertPlay(play("short", { heardFrom: short, heardUntil: short + 20_000 }), { channel: "chan" });
    await expect.poll(() => row("Song a").textContent()).toContain("Can scrobble");
    await ui().getByRole("button", { name: "Settings" }).click();
    expect(await ui().getByRole("checkbox", { name: /Start with Windows/ }).count()).toBe(0); // not the desktop app
    await ui().getByRole("checkbox", { name: /Can scrobble/ }).uncheck();
    await expect.poll(() => loadAppSettings(repo).showCanScrobble).toBe(false);
    await ui().getByRole("button", { name: "Plays" }).click();
    await expect.poll(() => row("Song short").textContent()).toContain("Won't scrobble");
    await expect.poll(() => row("Song a").textContent()).not.toContain("Can scrobble");
  });

  it("shows single-match plays under Unconfirmed", async () => {
    await ui().getByRole("button", { name: "Unconfirmed" }).click();
    await expect.poll(() => row("Song c").count()).toBe(1);
    expect(await row("Song c").textContent()).toContain("unconfirmed");
  });

  it("approves a play, which moves it to Approved, and un-approves it", async () => {
    await row("Song a").getByRole("button", { name: "Approve" }).click();
    await expect.poll(() => row("Song a").count()).toBe(0);
    expect(repo.getPlay("a")?.reviewStatus).toBe("approved");
    await ui().getByRole("button", { name: "Approved", exact: true }).click();
    await row("Song a").getByRole("button", { name: "Unapprove" }).click();
    await expect.poll(() => repo.getPlay("a")?.reviewStatus).toBe("pending");
  });

  it("approves all songs that can be scrobbled at once, and undoes it", async () => {
    repo.upsertPlay(play("short", { heardFrom: NOW - 60_000, heardUntil: NOW - 50_000, estimatedStart: NOW - 60_000 }), { channel: "chan" });
    const button = ui().getByRole("button", { name: /^Approve all/ });
    await expect.poll(() => row("Song short").count(), { timeout: 8000 }).toBe(1);
    const ready = repo.listPlays({ filter: "pending" }).filter((p) => p.eligibility.eligible).map((p) => p.id);
    expect(await button.textContent()).toBe(`Approve all (${String(ready.length)})`);
    await button.click();
    await expect.poll(() => row("Song a").count()).toBe(0);
    expect(await row("Song short").count()).toBe(1);
    expect(repo.listApprovedPlays().map((p) => p.id).sort()).toEqual(ready.sort());
    await ui().getByRole("button", { name: "undo" }).click();
    await expect.poll(() => row("Song a").count()).toBe(1);
    expect(repo.listApprovedPlays()).toEqual([]);
  });

  it("warns about a possible duplicate until one of them is deleted", async () => {
    repo.upsertPlay(play("a2", { track: { artist: "Daft Punk", title: "Song a (Remastered)", durationSec: 200 }, estimatedStart: NOW - 4 * 60_000 }), { channel: "chan" });
    const twin = row("Song a (Remastered)");
    await expect.poll(() => twin.count(), { timeout: 8000 }).toBe(1);
    expect(await twin.textContent()).toContain("Possible duplicate");
    await twin.getByRole("button", { name: "Delete" }).click();
    await expect.poll(() => ui().getByText(/^Possible duplicate:/).count()).toBe(0);
  });

  it("searches the list", async () => {
    await expect.poll(() => row("Song a").count()).toBe(1);
    const box = ui().getByRole("searchbox", { name: "Search songs" });
    await box.fill("song B");
    await expect.poll(() => row("Song a").count()).toBe(0);
    expect(await row("Song b").count()).toBe(1);
    await box.fill("nothing like this");
    await expect.poll(() => ui().getByText(/No songs match/).count()).toBe(1);
    await box.fill("");
    await expect.poll(() => row("Song a").count()).toBe(1);
  });

  it("opens on the list named in the address", async () => {
    await ui().goto(`${baseUrl}/?opened=1#unconfirmed`);
    await expect.poll(() => row("Song c").count()).toBe(1);
    expect(await ui().getByRole("button", { name: "Unconfirmed" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("edits artist, title and length, marks the play edited, and undoes the edits", async () => {
    await row("Song b").getByRole("button", { name: "Edit" }).click();
    const form = ui().getByRole("form", { name: "Edit Daft Punk – Song b" });
    await form.getByLabel("Title").fill("Harder, Better");
    await form.getByLabel("Length (m:ss)").fill("3:45");
    await form.getByRole("button", { name: "Save" }).click();
    await expect.poll(() => row("Harder, Better").count()).toBe(1);
    expect(await row("Harder, Better").textContent()).toContain("3:45");
    expect(await row("Harder, Better").textContent()).toContain("edited");
    expect(repo.getPlay("b")).toMatchObject({ title: "Harder, Better", durationSec: 225, detected: { title: "Song b" } });

    await row("Harder, Better").getByRole("button", { name: "Edit" }).click();
    await ui().getByRole("button", { name: "undo all edits" }).click();
    await expect.poll(() => row("Song b").count()).toBe(1);
    expect(repo.getPlay("b")?.edited).toEqual([]);
  });

  it("refuses an invalid edit with a message", async () => {
    await row("Song b").getByRole("button", { name: "Edit" }).click();
    const form = ui().getByRole("form", { name: "Edit Daft Punk – Song b" });
    await form.getByLabel("Length (m:ss)").fill("three minutes");
    await form.getByRole("button", { name: "Save" }).click();
    expect(await ui().getByRole("alert").textContent()).toContain("Length must look like 3:25");
    expect(repo.getPlay("b")?.edited).toEqual([]);
  });

  it("deletes a play and restores it from Deleted", async () => {
    await row("Song a").getByRole("button", { name: "Delete" }).click();
    await expect.poll(() => row("Song a").count()).toBe(0);
    await ui().getByRole("button", { name: "Deleted" }).click();
    await row("Song a").getByRole("button", { name: "Restore" }).click();
    await expect.poll(() => repo.getPlay("a")?.deleted).toBe(false);
  });
});

describe("review page: providers and settings", () => {
  it("renders a form from the provider's declared settings and saves it", async () => {
    await ui().getByRole("button", { name: "Providers" }).click();
    const form = ui().getByRole("form", { name: "Fake provider settings" });
    await expect.poll(() => form.count()).toBe(1);
    expect(await form.getByLabel("API token (required)").getAttribute("type")).toBe("password");
    expect(await form.getByLabel("Region").inputValue()).toBe("us");
    expect(await form.getByLabel("Clip length").getAttribute("type")).toBe("number");
    expect(await form.getByLabel("Fast mode").getAttribute("type")).toBe("checkbox");
    expect(await form.getByLabel("Quality (required)").inputValue()).toBe("lo");

    await form.getByRole("button", { name: "Save settings" }).click();
    await expect.poll(() => form.textContent()).toContain("required");
    expect(repo.providerSettings.get("fake")).toEqual({});

    await form.getByLabel("API token (required)").fill("secret-value-123");
    await form.getByLabel("Clip length").fill("20");
    await form.getByRole("button", { name: "Save settings" }).click();
    await expect.poll(() => form.textContent()).toContain("must be at most 12");

    await form.getByLabel("Clip length").fill("10");
    await form.getByLabel("Fast mode").check();
    await form.getByLabel("Quality (required)").selectOption("hi");
    await form.getByRole("button", { name: "Save settings" }).click();
    await expect.poll(() => repo.providerSettings.get("fake")).toEqual({ apiToken: "secret-value-123", clip: 10, fast: true, quality: "hi" });
    expect(await ui().content()).not.toContain("secret-value-123");
  });

  it("saves app settings", async () => {
    await ui().getByRole("button", { name: "Settings" }).click();
    const input = ui().getByLabel("Capture interval (s)");
    await expect.poll(() => input.inputValue()).toBe("30");
    await input.fill("45");
    await ui().getByRole("form", { name: "App settings" }).getByRole("button", { name: "Save settings" }).click();
    await expect.poll(() => loadAppSettings(repo).captureIntervalSec).toBe(45);
  });

  it("shows the provider status, including missing required settings", async () => {
    await expect.poll(() => ui().getByRole("status").first().textContent()).toContain("fake: needs settings (apiToken");
    await ui().getByRole("button", { name: "Providers" }).click();
    const form = ui().getByRole("form", { name: "Fake provider settings" });
    await form.getByLabel("API token (required)").fill("tok");
    await form.getByRole("button", { name: "Save settings" }).click();
    await expect.poll(() => ui().getByRole("status").first().textContent(), { timeout: 8000 }).toContain("fake: ready");
  });
});

describe("review page: Last.fm", () => {
  it("connects through Last.fm's sign-in page and the callback", async () => {
    await ui().getByRole("button", { name: "Settings" }).click();
    // Last.fm itself isn't reachable from the test: answer its page with an empty document.
    await ui().context().route("https://www.last.fm/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<p>last.fm</p>" }));
    const [popup] = await Promise.all([ui().waitForEvent("popup"), ui().getByRole("button", { name: "Connect Last.fm" }).click()]);
    const cb = new URL(popup.url()).searchParams.get("cb") ?? "";
    expect(cb).toBe(`${baseUrl}/lastfm/callback?state=browser-state`);
    await popup.goto(`${cb}&token=tok`);
    expect(await popup.textContent("body")).toContain("Connected as listener");
    await expect.poll(() => ui().getByRole("region", { name: "Last.fm" }).textContent(), { timeout: 8000 }).toContain("Connected as listener");
  });

  it("scrobbles approved plays at their start time and shows them as scrobbled", async () => {
    repo.setKv("lastfm.session", JSON.stringify({ name: "listener", key: "SK" }));
    await row("Song a").getByRole("button", { name: "Approve" }).click();
    await expect.poll(() => repo.getPlay("a")?.reviewStatus).toBe("approved");
    await ui().getByRole("button", { name: "Approved", exact: true }).click();
    await ui().getByRole("button", { name: "Scrobble approved" }).click();
    await expect.poll(() => ui().getByRole("status").filter({ hasText: "scrobbled" }).first().textContent()).toContain("1 scrobbled");
    expect(scrobbled.map((s) => [s.id, s.startedAt])).toEqual([["a", repo.getPlay("a")?.estimatedStart]]);
    await ui().getByRole("button", { name: "Scrobbled" }).click();
    await expect.poll(() => row("Song a").textContent()).toContain("Scrobbled");
  });

  it("asks to connect before scrobbling", async () => {
    await ui().getByRole("button", { name: "Approved", exact: true }).click();
    await expect.poll(() => ui().getByRole("region", { name: "Plays" }).textContent()).toContain("Not connected to Last.fm");
  });
});

describe("review page: installing providers", () => {
  it("installs an available provider after confirming, which then shows as installed and unofficial", async () => {
    await ui().getByRole("button", { name: "Providers" }).click();
    const available = ui().getByRole("region", { name: "Available providers" });
    await expect.poll(() => available.textContent()).toContain("Extra provider");
    let dialogText = "";
    ui().once("dialog", (d) => {
      dialogText = d.message();
      void d.accept();
    });
    await available.getByRole("button", { name: "Install" }).click();
    await expect.poll(() => available.textContent()).toContain("is installed");
    expect(dialogText).toContain("Only install providers you trust");
    const card = ui().getByRole("article", { name: "Extra provider" });
    await expect.poll(() => card.textContent()).toContain("unofficial");
    expect(await available.textContent()).toContain("Nothing else to install");
  });

  it("does nothing if the confirmation is cancelled", async () => {
    await ui().getByRole("button", { name: "Providers" }).click();
    const available = ui().getByRole("region", { name: "Available providers" });
    await expect.poll(() => available.textContent()).toContain("Extra provider");
    ui().once("dialog", (d) => void d.dismiss());
    await available.getByRole("button", { name: "Install" }).click();
    await ui().waitForTimeout(300);
    expect(host.list().some((p) => p.id === "extra")).toBe(false);
  });
});
