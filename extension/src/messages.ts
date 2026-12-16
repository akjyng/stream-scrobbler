/** Messages between the service worker and the offscreen document. */
export type ToOffscreen =
  | { readonly target: "offscreen"; readonly type: "start"; readonly streamId: string; readonly channel?: string; readonly appUrl: string; readonly token: string }
  | { readonly target: "offscreen"; readonly type: "stop" };

export type FromOffscreen =
  | { readonly target: "background"; readonly type: "status"; readonly text: string }
  | { readonly target: "background"; readonly type: "stopped"; readonly reason: string };

/** Messages from the toolbar popup to the background (both browsers). */
export type ToBackground =
  | { readonly target: "background"; readonly type: "popup-get" }
  | { readonly target: "background"; readonly type: "popup-start"; readonly tabId: number; readonly url: string; readonly streamId?: string }
  | { readonly target: "background"; readonly type: "popup-stop" };

export interface PopupReply {
  readonly session: { readonly tabId: number; readonly channel: string | undefined } | undefined;
  readonly lastText: string | undefined;
}

export interface StoredOptions {
  readonly appUrl: string;
  readonly token: string;
  /** Firefox only: start listening when a Twitch channel opens. */
  readonly autoListen: boolean;
  /** Channels to do that for; empty means all. */
  readonly autoChannels: readonly string[];
}

/** Sites the extension needs in Firefox, where the user grants them. */
export const LISTEN_ORIGINS = ["https://*.twitch.tv/*", "http://127.0.0.1/*", "http://localhost/*"];

export const DEFAULT_APP_URL = "http://127.0.0.1:8790";

export async function loadOptions(): Promise<StoredOptions> {
  const v = await chrome.storage.local.get(["appUrl", "token", "autoListen", "autoChannels"]);
  return {
    appUrl: typeof v.appUrl === "string" && v.appUrl !== "" ? v.appUrl : DEFAULT_APP_URL,
    token: typeof v.token === "string" ? v.token : "",
    autoListen: v.autoListen === true,
    autoChannels: Array.isArray(v.autoChannels) ? v.autoChannels.filter((c) => typeof c === "string") : [],
  };
}
