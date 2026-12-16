/**
 * The Firefox player script in a page with a stand-in player, run in headless Chromium. Firefox
 * keeps audio processing blocked until a click, and resume() pending meanwhile; that is imitated
 * (player-harness.js), because the test tool's own calls count as clicks. The extension API is a recorder.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

function tone(): Buffer {
  const rate = 8000;
  const frames = rate * 60;
  const wav = Buffer.alloc(44 + frames * 2);
  wav.write("RIFF", 0); wav.writeUInt32LE(36 + frames * 2, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) wav.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / rate)), 44 + i * 2);
  return wav;
}

interface Recorded { type: string; text?: string; reason?: string; channel?: string; peak?: number }
interface Harness { messages: Recorded[]; connected: number; tell(msg: object): void; addPlayer(): void; removePlayer(): void }

let browser: Browser;
let page: Page;

beforeAll(async () => {
  execFileSync("node", ["scripts/build-extension.mjs"], { cwd: ROOT });
  browser = await chromium.launch();
});
afterAll(async () => { await browser.close(); });

beforeEach(async () => {
  page = await browser.newPage();
  await page.route("https://player.test/**", (route) =>
    route.request().url().endsWith("tone.wav") ? route.fulfill({ contentType: "audio/wav", body: tone() }) : route.fulfill({ contentType: "text/html", body: "<!doctype html><p>page</p>" }));
  await page.goto("https://player.test/");
  await page.addScriptTag({ path: `${ROOT}tests/browser/player-harness.js` });
  await page.addScriptTag({ content: readFileSync(`${ROOT}extension/dist/firefox/content.js`, "utf8") });
  return () => page.close();
});

const harness = <T>(fn: (h: Harness) => T): Promise<T> => page.evaluate<T>(`(${fn.toString()})(window.h)`);
const lastStatus = () => harness((h) => h.messages.filter((m) => m.type === "status").at(-1)?.text);
const uploads = () => harness((h) => h.messages.filter((m) => m.type === "upload"));

describe("capturing the player", () => {
  it("started by itself: waits for the player, then for a click, and only then touches the sound", async () => {
    await harness((h) => { h.tell({ type: "start", channel: "chan", auto: true }); });
    await expect.poll(lastStatus).toMatch(/waiting for the stream/);

    await harness((h) => { h.addPlayer(); });
    await expect.poll(lastStatus, { timeout: 5000 }).toMatch(/click anywhere/);
    expect(await harness((h) => h.connected)).toBe(0);
    expect(await uploads()).toEqual([]);

    await page.mouse.click(5, 5);
    await expect.poll(async () => (await uploads()).length, { timeout: 8000 }).toBeGreaterThan(0);
    expect((await uploads()).at(-1)?.peak).toBeGreaterThan(1000);
    expect(await harness((h) => h.messages.find((m) => m.type === "config")?.channel)).toBe("chan");
  });

  it("gives up waiting when stopped", async () => {
    await harness((h) => { h.addPlayer(); });
    await harness((h) => { h.tell({ type: "start", channel: "chan", auto: true }); });
    await expect.poll(lastStatus, { timeout: 5000 }).toMatch(/click anywhere/);
    await harness((h) => { h.tell({ type: "stop" }); });
    await page.mouse.click(5, 5);
    await page.waitForTimeout(1500);
    expect(await harness((h) => h.connected)).toBe(0);
    expect(await uploads()).toEqual([]);
  });

  it("started by hand: says so when there is no player", async () => {
    await harness((h) => { h.tell({ type: "start", channel: "chan", auto: false }); });
    await expect.poll(() => harness((h) => h.messages.find((m) => m.type === "stopped")?.reason)).toMatch(/no playing video/);
  });

  it("moves to the new player when the page replaces it", async () => {
    await harness((h) => { h.addPlayer(); });
    await page.mouse.click(5, 5);
    await harness((h) => { h.tell({ type: "start", channel: "chan", auto: true }); });
    await expect.poll(async () => (await uploads()).length, { timeout: 8000 }).toBeGreaterThan(0);
    await harness((h) => { h.removePlayer(); h.addPlayer(); });
    await page.mouse.click(5, 5);
    await expect.poll(() => harness((h) => h.connected), { timeout: 8000 }).toBe(2);
    const before = (await uploads()).length;
    await expect.poll(async () => (await uploads()).slice(before + 1).some((u) => (u.peak ?? 0) > 1000), { timeout: 8000 }).toBe(true);
  });
});
