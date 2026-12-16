/** Options page: where the local app runs and the pairing token it printed. */
import { parseChannels } from "./lib/auto-listen.js";
import { DEFAULT_APP_URL, LISTEN_ORIGINS, loadOptions } from "./messages.js";

const appUrl = document.getElementById("appUrl") as HTMLInputElement;
const token = document.getElementById("token") as HTMLInputElement;
const result = document.getElementById("result") as HTMLParagraphElement;
const form = document.getElementById("form") as HTMLFormElement;

const autoListen = document.getElementById("autoListen") as HTMLInputElement;
const autoChannels = document.getElementById("autoChannels") as HTMLInputElement;

// Chrome only allows tab capture after a click, so this is for Firefox.
const canAutoListen = typeof chrome.tabCapture === "undefined";
(document.getElementById("auto") as HTMLElement).hidden = !canAutoListen;

autoListen.addEventListener("click", () => {
  if (!autoListen.checked) return;
  // Must be asked inside the click.
  void chrome.permissions.request({ origins: LISTEN_ORIGINS }).then((granted) => {
    if (granted) return;
    autoListen.checked = false;
    show("Automatic listening needs access to Twitch and the local app.", false);
  });
});

function show(text: string, ok: boolean): void {
  result.textContent = text;
  result.className = ok ? "ok" : "bad";
}

void loadOptions().then((o) => {
  appUrl.value = o.appUrl;
  token.value = o.token;
  autoListen.checked = o.autoListen;
  autoChannels.value = o.autoChannels.join(", ");
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void (async () => {
    const url = appUrl.value.trim() || DEFAULT_APP_URL;
    const channels = parseChannels(autoChannels.value);
    if (autoListen.checked && autoChannels.value.trim() !== "" && channels.length === 0) {
      show("Not saved: none of those look like Twitch channel names.", false); // empty would mean every channel
      return;
    }
    autoChannels.value = channels.join(", ");
    await chrome.storage.local.set({ appUrl: url, token: token.value.trim(), autoListen: canAutoListen && autoListen.checked, autoChannels: channels });
    try {
      const res = await fetch(new URL("/api/status", url), { headers: { "x-scrobbler-token": token.value.trim() } });
      if (res.status === 401) {
        show("Saved, but the app rejected the token. Copy it again from the app.", false);
        return;
      }
      if (!res.ok) {
        show(`Saved, but the app answered HTTP ${String(res.status)}.`, false);
        return;
      }
      const status = (await res.json()) as { provider: { active: string | null; state: string } };
      const p = status.provider;
      show(p.active === null ? "Saved and connected. No recognition provider is active in the app yet." : `Saved and connected. Provider: ${p.active} (${p.state}).`, true);
    } catch {
      show(`Saved, but couldn't reach the app at ${url}. Is it running?`, false);
    }
  })();
});
