/**
 * Firefox background script. Firefox has no tab capture API, so a content script taps the Twitch
 * player's <video> element instead; this script starts and stops it and talks to the local app
 * for it (the page's CSP and CORS rules would block the content script's own requests).
 */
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
async function start(tabId: number, url: string): Promise<void> {
  const options = await loadOptions();
  if (options.token === "") throw new Error("set the pairing token in settings first");
  const channel = channelFromUrl(url);
  if (channel === undefined) throw new Error("open a Twitch channel page first");
  await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  await setSession({ tabId, channel });
  await send(tabId, { target: "content", type: "start", channel });
  await showState(tabId, true, "listening");
}

async function handlePopup(msg: ToBackground): Promise<unknown> {
  switch (msg.type) {
    case "popup-get":
      return popupState();
    case "popup-stop":
      await stop("stopped from the menu");
      return {};
    case "popup-start":
      if (await getSession()) await stop("switched tabs");
      try {
        await start(msg.tabId, msg.url);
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
  const msg = raw as FromContent | ToBackground;
  const tabId = sender.tab?.id;
  switch (msg.type) {
    case "popup-get":
    case "popup-start":
    case "popup-stop":
      void handlePopup(msg).then(sendResponse);
      return true;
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
      void showState(tabId, true, msg.text);
      return false;
    case "stopped":
      void setSession(undefined).then(() => showState(tabId, false, `stopped (${msg.reason})`));
      return false;
  }
});
