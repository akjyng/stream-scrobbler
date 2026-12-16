/** The Firefox background script with a stand-in for the browser's extension API. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface Tab { id: number; url: string; active: boolean; status: string }
type Listener = (...args: never[]) => unknown;

function fakeChrome(local: Record<string, unknown>) {
  const tabs = new Map<number, Tab>();
  const sent: { tabId: number; type: string; channel?: string; auto?: boolean }[] = [];
  const listeners: Record<string, Listener> = {};
  const event = (name: string) => ({ addListener: (fn: Listener) => { listeners[name] = fn; } });
  const area = (name: string, data: Record<string, unknown>) => ({
    get: (keys: string | string[]) => Promise.resolve(Object.fromEntries([keys].flat().filter((k) => k in data).map((k) => [k, data[k]]))),
    set: (values: Record<string, unknown>) => {
      Object.assign(data, values);
      if (name === "local") (listeners.storage as (c: object, a: string) => void)({}, "local");
      return Promise.resolve();
    },
    remove: (key: string) => { Reflect.deleteProperty(data, key); return Promise.resolve(); },
  });
  const nothing = () => Promise.resolve();
  const chrome = {
    storage: { local: area("local", local), session: area("session", {}), onChanged: event("storage") },
    action: { setBadgeText: nothing, setBadgeBackgroundColor: nothing, setTitle: nothing },
    scripting: { executeScript: nothing },
    tabs: {
      query: () => Promise.resolve([...tabs.values()].filter((t) => t.url.includes("twitch.tv"))),
      get: (id: number) => { const t = tabs.get(id); return t ? Promise.resolve(t) : Promise.reject(new Error("no tab")); },
      sendMessage: (tabId: number, msg: object) => { sent.push({ tabId, ...msg } as (typeof sent)[number]); return Promise.resolve(); },
      onRemoved: event("removed"), onUpdated: event("updated"),
    },
    runtime: { onMessage: event("message"), onStartup: event("startup") },
  };
  const settle = () => new Promise((r) => setTimeout(r, 20));
  const updated = (id: number, change: object) => { (listeners.updated as (id: number, c: object) => void)(id, change); };
  return {
    chrome, sent, settle,
    /** A full page load. */
    async open(id: number, path: string, active = true) {
      const url = `https://www.twitch.tv/${path}`;
      tabs.set(id, { id, url, active, status: "loading" });
      updated(id, { status: "loading", url });
      tabs.set(id, { id, url, active, status: "complete" });
      updated(id, { status: "complete" });
      await settle();
    },
    /** Moving within Twitch: the address changes without a page load. */
    async move(id: number, path: string) {
      const url = `https://www.twitch.tv/${path}`;
      tabs.set(id, { id, url, active: true, status: "complete" });
      updated(id, { url });
      await settle();
    },
    async reload(id: number) {
      updated(id, { status: "loading" });
      updated(id, { status: "complete" });
      await settle();
    },
    async shut(id: number) {
      tabs.delete(id);
      (listeners.removed as (id: number) => void)(id);
      await settle();
    },
    async message(msg: object, tabId?: number) {
      (listeners.message as (m: object, s: object, r: () => void) => void)({ target: "background", ...msg }, { tab: { id: tabId } }, () => undefined);
      await settle();
    },
  };
}

async function load(local: Record<string, unknown> = { token: "t", autoListen: true }) {
  const fake = fakeChrome(local);
  vi.stubGlobal("chrome", fake.chrome);
  // Not a literal path: the extension is type-checked separately, with browser types.
  const script = "../../../extension/src/firefox/background.js";
  await import(script);
  return fake;
}

beforeEach(() => { vi.resetModules(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("automatic listening in Firefox", () => {
  it("starts when a channel opens, once", async () => {
    const b = await load();
    await b.open(1, "directory");
    expect(b.sent).toEqual([]);
    await b.open(2, "alpha");
    expect(b.sent).toMatchObject([{ tabId: 2, type: "start", channel: "alpha", auto: true }]);
    await b.open(3, "beta");
    expect(b.sent).toHaveLength(1);
  });

  it.each([{ token: "t" }, { token: "", autoListen: true }, { token: "t", autoListen: true, autoChannels: ["zeta"] }])("doesn't start with settings %j", async (local) => {
    const b = await load(local);
    await b.open(1, "alpha");
    expect(b.sent).toEqual([]);
  });

  it("follows the tab to another channel, and survives a reload", async () => {
    const b = await load();
    await b.open(1, "alpha");
    await b.move(1, "beta");
    await b.reload(1);
    expect(b.sent.map((m) => `${m.type} ${m.channel ?? ""}`.trim())).toEqual(["start alpha", "stop", "start beta", "stop", "start beta"]);
  });

  it("moves on to another open channel when the tab closes", async () => {
    const b = await load();
    await b.open(1, "alpha");
    await b.open(2, "beta");
    await b.shut(1);
    expect(b.sent.at(-1)).toMatchObject({ tabId: 2, type: "start", channel: "beta" });
  });

  it("stays stopped after Stop, even after a reload, until another channel opens", async () => {
    const b = await load();
    await b.open(1, "alpha");
    await b.open(2, "beta");
    await b.message({ type: "popup-stop" });
    await b.reload(1);
    expect(b.sent.filter((m) => m.type === "start")).toHaveLength(1);
    await b.move(1, "gamma");
    expect(b.sent.at(-1)).toMatchObject({ type: "start", channel: "gamma" });
  });

  it("doesn't retry after a failure that needs the user, until the settings change", async () => {
    const b = await load({ token: "wrong", autoListen: true });
    await b.open(1, "alpha");
    await b.message({ type: "stopped", reason: "the app refused the pairing token" }, 1);
    await b.reload(1);
    expect(b.sent.filter((m) => m.type === "start")).toHaveLength(1);
    await b.chrome.storage.local.set({ token: "right" });
    await b.settle();
    expect(b.sent.filter((m) => m.type === "start")).toHaveLength(2);
  });

  it("starts by hand whether or not it's turned on", async () => {
    const b = await load({ token: "t" });
    await b.open(1, "alpha");
    await b.message({ type: "popup-start", tabId: 1, url: "https://www.twitch.tv/alpha" });
    expect(b.sent).toMatchObject([{ type: "start", channel: "alpha", auto: false }]);
  });
});
