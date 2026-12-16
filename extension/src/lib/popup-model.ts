/** What the toolbar popup shows, from the state it gathered. Pure, so it can be unit-tested. */

export type AppState =
  | { readonly kind: "unknown" }
  | { readonly kind: "unreachable"; readonly url: string }
  | { readonly kind: "bad-token" }
  | { readonly kind: "ok"; readonly provider: string | null; readonly providerState: string; readonly toReview: number;
      /** Set when the provider's request limit is used up, or nearly. */
      readonly limit?: { readonly used: number; readonly max: number; readonly reached: boolean } };

export interface PopupInput {
  readonly hasToken: boolean;
  readonly app: AppState;
  /** The active tab's Twitch channel, if it is one. */
  readonly tabChannel: string | undefined;
  readonly session: { readonly tabId: number; readonly channel: string | undefined; readonly thisTab: boolean } | undefined;
  readonly lastText: string | undefined;
}

export interface PopupView {
  readonly app: { readonly text: string; readonly tone: "ok" | "warn" | "bad" };
  readonly tab: string;
  readonly button: { readonly label: string; readonly action: "start" | "stop"; readonly disabled: boolean };
  readonly status: string | undefined;
  readonly review: string | undefined;
}

function appLine(input: PopupInput): PopupView["app"] {
  if (!input.hasToken) return { text: "Not set up: open settings (⚙) and paste the app's pairing token.", tone: "bad" };
  const a = input.app;
  switch (a.kind) {
    case "unknown":
      return { text: "Checking the app…", tone: "warn" };
    case "unreachable":
      return { text: `The app isn't running at ${a.url}. Start it, then try again.`, tone: "bad" };
    case "bad-token":
      return { text: "The app rejected the pairing token: copy it again into settings (⚙).", tone: "bad" };
    case "ok":
      if (a.provider === null) return { text: "Connected · no recognition provider active", tone: "warn" };
      if (a.providerState === "ready" && a.limit) {
        const { used, max, reached } = a.limit;
        return { text: reached ? `${a.provider} reached its limit of ${String(max)} requests: songs aren't recognised for now. See the review page.` : `Connected · ${a.provider} used ${String(used)} of ${String(max)} requests`, tone: "warn" };
      }
      return { text: `Connected · ${a.provider} ${a.providerState}`, tone: a.providerState === "ready" ? "ok" : "warn" };
  }
}

export function popupView(input: PopupInput): PopupView {
  const app = appLine(input);
  const s = input.session;
  const tab =
    s && !s.thisTab
      ? `Listening to ${s.channel ?? "a tab"} in another tab.${input.tabChannel === undefined ? "" : ` This tab: ${input.tabChannel}.`}`
      : input.tabChannel === undefined
        ? "Open a Twitch channel to listen."
        : `Twitch channel: ${input.tabChannel}`;
  const canStart = app.tone !== "bad" && input.tabChannel !== undefined;
  const button: PopupView["button"] =
    s && (s.thisTab || input.tabChannel === undefined)
      ? { label: "Stop listening", action: "stop", disabled: false }
      : { label: s ? "Listen to this tab instead" : "Start listening", action: "start", disabled: !canStart };
  const n = input.app.kind === "ok" ? input.app.toReview : 0;
  return {
    app,
    tab,
    button,
    status: s ? input.lastText : undefined,
    review: n > 0 ? `${String(n)} ${n === 1 ? "play" : "plays"} to review` : undefined,
  };
}
