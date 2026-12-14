/** Options page: where the local app runs and the pairing token it printed. */
import { DEFAULT_APP_URL, loadOptions } from "./messages.js";

const appUrl = document.getElementById("appUrl") as HTMLInputElement;
const token = document.getElementById("token") as HTMLInputElement;
const result = document.getElementById("result") as HTMLParagraphElement;
const form = document.getElementById("form") as HTMLFormElement;

function show(text: string, ok: boolean): void {
  result.textContent = text;
  result.className = ok ? "ok" : "bad";
}

void loadOptions().then((o) => {
  appUrl.value = o.appUrl;
  token.value = o.token;
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void (async () => {
    const url = appUrl.value.trim() || DEFAULT_APP_URL;
    await chrome.storage.local.set({ appUrl: url, token: token.value.trim() });
    try {
      const res = await fetch(new URL("/api/status", url), { headers: { "x-scrobbler-token": token.value.trim() } });
      if (res.status === 401) {
        show("Saved, but the app rejected the token. Copy it again from the app's startup log.", false);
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
      show(`Saved, but couldn't reach the app at ${url}. Is it running (npm start)?`, false);
    }
  })();
});
