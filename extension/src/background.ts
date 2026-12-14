/**
 * Service worker. A toolbar click (the user gesture tab capture needs) starts or stops listening
 * to that tab. Capture itself runs in the offscreen document, which outlives this worker.
 */
import { channelFromUrl } from "./lib/channel.js";
import { loadOptions, type FromOffscreen, type ToOffscreen } from "./messages.js";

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

async function showState(tabId: number | undefined, on: boolean, title?: string): Promise<void> {
  await chrome.action.setBadgeText({ text: on ? "ON" : "", ...(tabId !== undefined && { tabId }) });
  await chrome.action.setBadgeBackgroundColor({ color: "#2b7a3d" });
  await chrome.action.setTitle({
    title: title ?? (on ? "Livestream Scrobbler: listening (click to stop)" : "Livestream Scrobbler: click to start listening to this tab"),
    ...(tabId !== undefined && { tabId }),
  });
}

async function stop(reason: string): Promise<void> {
  const session = await getSession();
  await setSession(undefined);
  const msg: ToOffscreen = { target: "offscreen", type: "stop" };
  await chrome.runtime.sendMessage(msg).catch(() => undefined);
  if (session) await showState(session.tabId, false, `Livestream Scrobbler: stopped (${reason}). Click to start again.`).catch(() => undefined);
}

async function start(tab: chrome.tabs.Tab): Promise<void> {
  if (tab.id === undefined) return;
  const options = await loadOptions();
  if (options.token === "") {
    await chrome.runtime.openOptionsPage();
    return;
  }
  const channel = tab.url === undefined ? undefined : channelFromUrl(tab.url);
  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
  await ensureOffscreen();
  await setSession({ tabId: tab.id, channel });
  const msg: ToOffscreen = {
    target: "offscreen",
    type: "start",
    streamId,
    appUrl: options.appUrl,
    token: options.token,
    ...(channel !== undefined && { channel }),
  };
  await chrome.runtime.sendMessage(msg);
  await showState(tab.id, true);
}

chrome.action.onClicked.addListener((tab) => {
  void (async () => {
    const session = await getSession();
    if (session) {
      const sameTab = session.tabId === tab.id;
      await stop("clicked");
      if (sameTab) return;
    }
    try {
      await start(tab);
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
      // Moved to another channel or page within Twitch.
      if (channelFromUrl(change.url) !== s.channel) await stop("navigated away");
    } else if (change.status === "loading") {
      // Without host permission for the new site the URL is hidden: the tab left Twitch.
      const tab = await chrome.tabs.get(tabId);
      if (tab.url === undefined || channelFromUrl(tab.url) !== s.channel) await stop("navigated away");
    }
  });
});

chrome.runtime.onMessage.addListener((raw: unknown) => {
  if ((raw as { target?: unknown } | undefined)?.target !== "background") return;
  const msg = raw as FromOffscreen;
  void getSession().then(async (s) => {
    if (msg.type === "stopped") {
      await setSession(undefined);
      if (s) await showState(s.tabId, false, `Livestream Scrobbler: stopped (${msg.reason}). Click to start again.`);
    } else if (s) {
      await showState(s.tabId, true, `Livestream Scrobbler: ${msg.text} (click to stop)`);
    }
  });
});
