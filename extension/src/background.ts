/**
 * Service worker. The toolbar popup starts and stops listening: it requests the tab-capture
 * stream id inside its click (the user gesture tab capture needs) and passes it here. Capture
 * itself runs in the offscreen document, which outlives this worker.
 */
import { channelFromUrl } from "./lib/channel.js";
import { loadOptions, type FromOffscreen, type PopupReply, type ToBackground, type ToOffscreen } from "./messages.js";

const OFFSCREEN_URL = "offscreen.html";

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

async function ensureOffscreen(): Promise<void> {
  const contexts = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT] });
  if (contexts.length > 0) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: [chrome.offscreen.Reason.USER_MEDIA],
    justification: "Capture short audio clips from the tab for song recognition",
  });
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

async function stop(reason: string): Promise<void> {
  const session = await getSession();
  await setSession(undefined);
  const msg: ToOffscreen = { target: "offscreen", type: "stop" };
  await chrome.runtime.sendMessage(msg).catch(() => undefined);
  if (session) await showState(session.tabId, false, `stopped (${reason})`).catch(() => undefined);
}

async function start(tabId: number, url: string, streamId: string): Promise<void> {
  const options = await loadOptions();
  if (options.token === "") throw new Error("set the pairing token in settings first");
  const channel = channelFromUrl(url);
  await ensureOffscreen();
  await setSession({ tabId, channel });
  const msg: ToOffscreen = {
    target: "offscreen",
    type: "start",
    streamId,
    appUrl: options.appUrl,
    token: options.token,
    ...(channel !== undefined && { channel }),
  };
  await chrome.runtime.sendMessage(msg);
  await showState(tabId, true, "listening");
}

async function handlePopup(msg: ToBackground): Promise<unknown> {
  switch (msg.type) {
    case "popup-get":
      return popupState();
    case "popup-stop":
      await stop("stopped from the menu");
      return {};
    case "popup-start": {
      if (await getSession()) await stop("switched tabs");
      if (msg.streamId === undefined) return { error: "no capture stream for this tab" };
      try {
        await start(msg.tabId, msg.url, msg.streamId);
        return {};
      } catch (e) {
        await setSession(undefined);
        const error = `could not start: ${e instanceof Error ? e.message : String(e)}`;
        await showState(msg.tabId, false, error);
        return { error };
      }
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
      // Moved to another channel or page within Twitch.
      if (channelFromUrl(change.url) !== s.channel) await stop("navigated away");
    } else if (change.status === "loading") {
      // Without host permission for the new site the URL is hidden: the tab left Twitch.
      const tab = await chrome.tabs.get(tabId);
      if (tab.url === undefined || channelFromUrl(tab.url) !== s.channel) await stop("navigated away");
    }
  });
});

chrome.runtime.onMessage.addListener((raw: unknown, _sender, sendResponse: (reply: unknown) => void) => {
  if ((raw as { target?: unknown } | undefined)?.target !== "background") return false;
  const msg = raw as FromOffscreen | ToBackground;
  if (msg.type === "popup-get" || msg.type === "popup-start" || msg.type === "popup-stop") {
    void handlePopup(msg).then(sendResponse);
    return true;
  }
  void getSession().then(async (s) => {
    if (msg.type === "stopped") {
      await setSession(undefined);
      if (s) await showState(s.tabId, false, `stopped (${msg.reason})`);
    } else if (s) {
      await showState(s.tabId, true, msg.text);
    }
  });
  return false;
});
