/**
 * Toolbar popup (Chrome and Firefox): app and provider status, start/stop listening to the
 * current tab, the latest result, and shortcuts to settings, the review page and the side panel.
 * Starting happens inside the click: Chrome needs the tab-capture stream id requested from this
 * user gesture, and Firefox needs its site-access request made before any await.
 */
import { channelFromUrl } from "./lib/channel.js";
import { popupView, type AppState } from "./lib/popup-model.js";
import { LISTEN_ORIGINS, loadOptions, type PopupReply, type ToBackground } from "./messages.js";

const IS_CHROME = typeof chrome.tabCapture !== "undefined";

function el(id: string): HTMLElement {
  const found = document.getElementById(id);
  if (!found) throw new Error(`popup.html has no #${id}`);
  return found;
}
const appEl = el("app");
const tabEl = el("tab");
const toggle = el("toggle") as HTMLButtonElement;
const statusEl = el("status");
const messageEl = el("message");

let activeTab: chrome.tabs.Tab | undefined;
let action: "start" | "stop" = "start";

function showMessage(text: string | undefined): void {
  messageEl.hidden = text === undefined;
  messageEl.textContent = text ?? "";
}

async function appState(appUrl: string, token: string): Promise<AppState> {
  if (token === "") return { kind: "unknown" };
  const headers = { "x-scrobbler-token": token };
  try {
    const res = await fetch(new URL("/api/status", appUrl), { headers });
    if (res.status === 401) return { kind: "bad-token" };
    if (!res.ok) return { kind: "unreachable", url: appUrl };
    const status = (await res.json()) as { provider?: { active?: string | null; state?: string; limit?: { used: number; max: number; until: number | null } } };
    const plays = await fetch(new URL("/api/plays?filter=pending&limit=100", appUrl), { headers })
      .then((r) => (r.ok ? (r.json() as Promise<unknown[]>) : []))
      .catch(() => []);
    const limit = status.provider?.limit;
    return {
      kind: "ok",
      provider: status.provider?.active ?? null,
      providerState: status.provider?.state ?? "unknown",
      toReview: plays.length,
      ...(limit && { limit: { used: limit.used, max: limit.max, reached: limit.until !== null } }),
    };
  } catch {
    return { kind: "unreachable", url: appUrl };
  }
}

async function render(): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTab = tab;
  const options = await loadOptions();
  const reply: PopupReply | undefined = await chrome.runtime.sendMessage({ target: "background", type: "popup-get" } satisfies ToBackground);
  const view = popupView({
    hasToken: options.token !== "",
    app: await appState(options.appUrl, options.token),
    tabChannel: tab?.url === undefined ? undefined : channelFromUrl(tab.url),
    session: reply?.session && { ...reply.session, thisTab: reply.session.tabId === tab?.id },
    lastText: reply?.lastText,
  });
  appEl.textContent = view.app.text;
  appEl.className = view.app.tone;
  tabEl.textContent = view.tab;
  toggle.textContent = view.button.label;
  toggle.disabled = view.button.disabled;
  toggle.classList.toggle("stop", view.button.action === "stop");
  action = view.button.action;
  statusEl.hidden = view.status === undefined;
  statusEl.textContent = view.status ?? "";
  const review = el("review");
  review.textContent = view.review === undefined ? "Open review page" : `Open review page (${view.review})`;
}

toggle.addEventListener("click", () => {
  const tab = activeTab;
  if (tab?.id === undefined) return;
  const tabId = tab.id;
  if (action === "stop") {
    void chrome.runtime.sendMessage({ target: "background", type: "popup-stop" } satisfies ToBackground).then(render);
    return;
  }
  toggle.disabled = true;
  showMessage(undefined);
  // Both requests must start synchronously inside the click.
  const streamId = IS_CHROME ? chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }) : Promise.resolve(undefined);
  const granted = IS_CHROME ? Promise.resolve(true) : chrome.permissions.request({ origins: LISTEN_ORIGINS });
  void (async () => {
    try {
      if (!(await granted)) {
        showMessage("Firefox needs access to Twitch and the local app: allow it, then click Start again.");
        return;
      }
      const id = await streamId;
      const reply: { error?: string } | undefined = await chrome.runtime.sendMessage({
        target: "background",
        type: "popup-start",
        tabId,
        url: tab.url ?? "",
        ...(id !== undefined && { streamId: id }),
      } satisfies ToBackground);
      if (reply?.error !== undefined) showMessage(reply.error);
    } catch (e) {
      showMessage(`Couldn't start: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      await render();
    }
  })();
});

el("settings").addEventListener("click", () => {
  void chrome.runtime.openOptionsPage().then(() => {
    window.close();
  });
});

el("review").addEventListener("click", () => {
  void loadOptions().then(async (o) => {
    await chrome.tabs.create({ url: new URL("/", o.appUrl).toString() });
    window.close();
  });
});

interface SidebarAction {
  open(): Promise<void>;
}
el("panel").addEventListener("click", () => {
  // Must be called synchronously in the click, like the requests above.
  const sidebar = (globalThis as { browser?: { sidebarAction?: SidebarAction } }).browser?.sidebarAction;
  const opening = sidebar
    ? sidebar.open()
    : activeTab?.windowId !== undefined
      ? chrome.sidePanel.open({ windowId: activeTab.windowId })
      : Promise.resolve();
  void opening.then(
    () => {
      window.close();
    },
    (e: unknown) => {
      showMessage(`Couldn't open the side panel: ${e instanceof Error ? e.message : String(e)}`);
    },
  );
});

void render();
// Keep the latest result fresh while the popup stays open.
setInterval(() => void render(), 3000);
