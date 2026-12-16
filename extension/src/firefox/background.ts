/**
 * Firefox background script. Firefox has no tab capture API, so a content script taps the Twitch
 * player's <video> element instead; this script starts and stops it and talks to the local app
 * for it (the page's CSP and CORS rules would block the content script's own requests).
 */
import { pickTab, stillDismissed, type Dismissed, type TabInfo } from "../lib/auto-listen.js";
import { channelFromUrl } from "../lib/channel.js";
import { fetchCaptureConfig, uploadClip } from "../lib/upload.js";
import { loadOptions, type PopupReply, type ToBackground } from "../messages.js";
import type { FromContent, ToContent } from "./messages.js";

interface Session {
  readonly tabId: number;
  readonly channel: string | undefined;
}

async function getSession(): Promise<Session | undefined> {
  const v = await chrome.storage.session.get("session");
  return v.session as Session | undefined;
}

async function setSession(s: Session | undefined): Promise<void> {
  if (s) await chrome.storage.session.set({ session: s });
  else await chrome.storage.session.remove("session");
}

/** Starting and stopping run one at a time: a page load can trigger several at once. */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

async function getDismissed(): Promise<readonly Dismissed[]> {
  const v = await chrome.storage.session.get("dismissed");
  return (v.dismissed as readonly Dismissed[] | undefined) ?? [];
}

async function setDismissed(dismissed: readonly Dismissed[]): Promise<void> {
  await chrome.storage.session.set({ dismissed });
}

async function twitchTabs(): Promise<TabInfo[]> {
  const tabs = await chrome.tabs.query({ url: "https://*.twitch.tv/*" });
  return tabs.flatMap((t) => (t.id !== undefined && t.url !== undefined ? [{ id: t.id, url: t.url, active: t.active }] : []));
}

/** Don't start again by itself on the channels open now. */
async function dismiss(tabs: readonly TabInfo[]): Promise<void> {
  await setDismissed(
    tabs.flatMap((t) => {
      const channel = channelFromUrl(t.url);
      return channel === undefined ? [] : [{ tabId: t.id, channel }];
    }),
  );
}

/** Start listening by itself, if that's turned on and there is a channel to listen to. */
async function autoStart(): Promise<void> {
  const options = await loadOptions();
  if (!options.autoListen || options.token === "") return;
  const tabs = await twitchTabs(); // empty without access to Twitch
  const dismissed = stillDismissed(await getDismissed(), tabs);
  await setDismissed(dismissed);
  const tab = pickTab({ enabled: true, channels: options.autoChannels, listening: (await getSession()) !== undefined, dismissed, tabs });
  if (!tab) return;
  try {
    await start(tab.id, tab.url, true);
  } catch (e) {
    await setSession(undefined);
    await showState(tab.id, false, `could not start: ${e instanceof Error ? e.message : String(e)}`).catch(() => undefined);
  }
}

async function showState(tabId: number | undefined, on: boolean, text?: string): Promise<void> {
  if (text !== undefined) await chrome.storage.session.set({ lastText: text });
  await chrome.action.setBadgeText({ text: on ? "ON" : "", ...(tabId !== undefined && { tabId }) });
  await chrome.action.setBadgeBackgroundColor({ color: "#2b7a3d" });
  await chrome.action.setTitle({
    title: `Livestream Scrobbler: ${text ?? (on ? "listening" : "not listening")}`,
    ...(tabId !== undefined && { tabId }),
  });
}

async function popupState(): Promise<PopupReply> {
  const v = await chrome.storage.session.get(["session", "lastText"]);
  return { session: v.session as Session | undefined, lastText: typeof v.lastText === "string" ? v.lastText : undefined };
}

async function send(tabId: number, msg: ToContent): Promise<void> {
  await chrome.tabs.sendMessage(tabId, msg);
}

async function stop(reason: string): Promise<void> {
  const session = await getSession();
  await setSession(undefined);
  if (!session) return;
  await send(session.tabId, { target: "content", type: "stop" }).catch(() => undefined);
  await showState(session.tabId, false, `stopped (${reason})`).catch(() => undefined);
}

/** Site access was already requested by the popup, inside its click. */
async function start(tabId: number, url: string, auto: boolean): Promise<void> {
  const options = await loadOptions();
  if (options.token === "") throw new Error("set the pairing token in settings first");
  const channel = channelFromUrl(url);
  if (channel === undefined) throw new Error("open a Twitch channel page first");
  await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  await setSession({ tabId, channel });
  await send(tabId, { target: "content", type: "start", channel, auto });
  await showState(tabId, true, "listening");
}

async function handlePopup(msg: ToBackground): Promise<unknown> {
  switch (msg.type) {
    case "popup-get":
      return popupState();
    case "popup-stop":
      await stop("stopped from the menu");
      await dismiss(await twitchTabs().catch(() => []));
      return {};
    case "popup-start":
      if (await getSession()) await stop("switched tabs");
      try {
        await start(msg.tabId, msg.url, false);
        return {};
      } catch (e) {
        await setSession(undefined);
        const error = `could not start: ${e instanceof Error ? e.message : String(e)}`;
        await showState(msg.tabId, false, error);
        return { error };
      }
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  void serial(async () => {
    const s = await getSession();
    if (s?.tabId === tabId) await stop("tab closed");
    await autoStart();
  });
});

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.url === undefined && change.status === undefined) return;
  void serial(async () => {
    const s = await getSession();
    if (s?.tabId === tabId) {
      if (change.url !== undefined && channelFromUrl(change.url) !== s.channel) {
        await stop("navigated away");
      } else if (change.status === "loading" && change.url === undefined) {
        // A full page load replaces the content script, so capture can't continue.
        const tab = await chrome.tabs.get(tabId);
        await stop(tab.url !== undefined && channelFromUrl(tab.url) === s.channel ? "page reloaded" : "navigated away");
      }
    }
    // Moving within Twitch changes the address without a page load; otherwise wait for the page.
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    if (tab?.status === "complete") await autoStart();
  });
});

// Tabs restored with the browser may have loaded before this script did.
chrome.runtime.onStartup.addListener(() => {
  void serial(autoStart);
});

// New settings: forget earlier stops and look again.
chrome.storage.onChanged.addListener((_changes, area) => {
  if (area !== "local") return;
  void serial(async () => {
    await setDismissed([]);
    await autoStart();
  });
});

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse: (reply: unknown) => void) => {
  if ((raw as { target?: unknown } | undefined)?.target !== "background") return false;
  const msg = raw as FromContent | ToBackground;
  const tabId = sender.tab?.id;
  switch (msg.type) {
    case "popup-get":
    case "popup-start":
    case "popup-stop":
      void serial(() => handlePopup(msg)).then(sendResponse);
      return true;
    case "config":
      void loadOptions()
        .then((o) => fetchCaptureConfig(o.appUrl, o.token, fetch, msg.channel))
        .then(sendResponse);
      return true;
    case "upload":
      void loadOptions()
        .then((o) =>
          uploadClip(
            {
              appUrl: o.appUrl,
              token: o.token,
              clip: { pcm: Int16Array.from(msg.pcm), sampleRate: msg.sampleRate, channels: msg.channels, capturedAt: msg.capturedAt },
              ...(msg.channel !== undefined && { channel: msg.channel }),
            },
            fetch,
          ),
        )
        .then(sendResponse);
      return true;
    case "status":
      void showState(tabId, true, msg.text);
      return false;
    case "stopped":
      void serial(async () => {
        await setSession(undefined);
        await showState(tabId, false, `stopped (${msg.reason})`);
        await dismiss(await twitchTabs().catch(() => [])); // it would only fail again
      });
      return false;
  }
});
