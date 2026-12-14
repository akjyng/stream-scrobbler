/**
 * Firefox background script. Firefox has no tab capture API, so a content script taps the Twitch
 * player's <video> element instead; this script starts and stops it and talks to the local app
 * for it (the page's CSP and CORS rules would block the content script's own requests).
 */
import { channelFromUrl } from "../lib/channel.js";
import { fetchCaptureConfig, uploadClip } from "../lib/upload.js";
import { loadOptions } from "../messages.js";
import type { FromContent, ToContent } from "./messages.js";

const ORIGINS = ["https://*.twitch.tv/*", "http://127.0.0.1/*", "http://localhost/*"];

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

async function showState(tabId: number | undefined, on: boolean, title?: string): Promise<void> {
  await chrome.action.setBadgeText({ text: on ? "ON" : "", ...(tabId !== undefined && { tabId }) });
  await chrome.action.setBadgeBackgroundColor({ color: "#2b7a3d" });
  await chrome.action.setTitle({
    title: title ?? (on ? "Livestream Scrobbler: listening (click to stop)" : "Livestream Scrobbler: click to start listening to this tab"),
    ...(tabId !== undefined && { tabId }),
  });
}

async function send(tabId: number, msg: ToContent): Promise<void> {
  await chrome.tabs.sendMessage(tabId, msg);
}

async function stop(reason: string): Promise<void> {
  const session = await getSession();
  await setSession(undefined);
  if (!session) return;
  await send(session.tabId, { target: "content", type: "stop" }).catch(() => undefined);
  await showState(session.tabId, false, `Livestream Scrobbler: stopped (${reason}). Click to start again.`).catch(() => undefined);
}

async function start(tab: chrome.tabs.Tab, granted: boolean): Promise<void> {
  if (tab.id === undefined) return;
  if (!granted) {
    await showState(tab.id, false, "Livestream Scrobbler: needs access to Twitch and the local app. Click again to allow.");
    return;
  }
  const options = await loadOptions();
  if (options.token === "") {
    await chrome.runtime.openOptionsPage();
    return;
  }
  const channel = tab.url === undefined ? undefined : channelFromUrl(tab.url);
  if (channel === undefined) {
    await showState(tab.id, false, "Livestream Scrobbler: open a Twitch channel page first.");
    return;
  }
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
  await setSession({ tabId: tab.id, channel });
  await send(tab.id, { target: "content", type: "start", channel });
  await showState(tab.id, true);
}

chrome.action.onClicked.addListener((tab) => {
  // Firefox only allows a permission request directly inside the click handler, before any await.
  const permission = chrome.permissions.request({ origins: ORIGINS });
  void (async () => {
    const granted = await permission.catch(() => false);
    const session = await getSession();
    if (session) {
      const sameTab = session.tabId === tab.id;
      await stop("clicked");
      if (sameTab) return;
    }
    try {
      await start(tab, granted);
    } catch (e) {
      await setSession(undefined);
      await showState(tab.id, false, `Livestream Scrobbler: could not start: ${e instanceof Error ? e.message : String(e)}`);
    }
  })();
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void getSession().then((s) => (s?.tabId === tabId ? stop("tab closed") : undefined));
});

chrome.tabs.onUpdated.addListener((tabId, change) => {
  void getSession().then(async (s) => {
    if (s?.tabId !== tabId) return;
    if (change.url !== undefined) {
      if (channelFromUrl(change.url) !== s.channel) await stop("navigated away");
    } else if (change.status === "loading") {
      // A full page load replaces the content script, so capture can't continue.
      const tab = await chrome.tabs.get(tabId);
      await stop(tab.url !== undefined && channelFromUrl(tab.url) === s.channel ? "page reloaded" : "navigated away");
    }
  });
});

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse: (reply: unknown) => void) => {
  if ((raw as { target?: unknown } | undefined)?.target !== "background") return false;
  const msg = raw as FromContent;
  const tabId = sender.tab?.id;
  switch (msg.type) {
    case "config":
      void loadOptions()
        .then((o) => fetchCaptureConfig(o.appUrl, o.token, fetch))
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
      void showState(tabId, true, `Livestream Scrobbler: ${msg.text} (click to stop)`);
      return false;
    case "stopped":
      void setSession(undefined).then(() => showState(tabId, false, `Livestream Scrobbler: stopped (${msg.reason}). Click to start again.`));
      return false;
  }
});
