/** What the tray icon shows, kept free of Electron so it can be tested. */

export interface TrayState {
  /** Plays waiting for review. */
  readonly pending: number;
  /** Plays approved but not sent to Last.fm yet. */
  readonly approved: number;
  readonly provider: { readonly active: string | null; readonly state: string };
  readonly lastfmConnected: boolean;
  readonly openAtLogin: boolean;
}

export type TrayAction = "open-pending" | "open-approved" | "copy-token" | "edit-keys" | "open-data" | "restart" | "quit";

export type TrayItem =
  | { readonly kind: "separator" }
  | { readonly kind: "info"; readonly label: string }
  | { readonly kind: "action"; readonly id: TrayAction; readonly label: string }
  | { readonly kind: "toggle"; readonly id: "open-at-login"; readonly label: string; readonly checked: boolean };

const withNotes = (label: string, notes: readonly string[]) => (notes.length === 0 ? label : `${label} (${notes.join(", ")})`);
const count = (n: number) => (n > 0 ? [String(n)] : []);

export function trayItems(s: TrayState): TrayItem[] {
  return [
    { kind: "action", id: "open-pending", label: withNotes("Songs to review", count(s.pending)) },
    { kind: "action", id: "open-approved", label: withNotes("Queued for Last.fm", [...count(s.approved), ...(s.lastfmConnected ? [] : ["not connected"])]) },
    { kind: "separator" },
    { kind: "info", label: `Recognition: ${s.provider.active === null ? "none chosen" : `${s.provider.active}, ${s.provider.state}`}` },
    { kind: "action", id: "copy-token", label: "Copy pairing token" },
    { kind: "action", id: "edit-keys", label: "Edit API keys…" },
    { kind: "action", id: "open-data", label: "Open data folder" },
    { kind: "toggle", id: "open-at-login", label: "Start with Windows", checked: s.openAtLogin },
    { kind: "separator" },
    { kind: "action", id: "restart", label: "Restart" },
    { kind: "action", id: "quit", label: "Quit" },
  ];
}

export function trayTooltip(s: Pick<TrayState, "pending" | "approved">): string {
  const waiting = [...(s.pending > 0 ? [`${String(s.pending)} to review`] : []), ...(s.approved > 0 ? [`${String(s.approved)} queued`] : [])];
  return `Livestream Scrobbler: ${waiting.length === 0 ? "nothing waiting" : waiting.join(", ")}`;
}

/** First contents of the keys file. Values starting with "your-" count as not configured. */
export function envTemplate(): string {
  return [
    "# API keys for Livestream Scrobbler. Replace the your-... values, save this file, then",
    "# choose Restart from the tray menu. Keep this file private.",
    "",
    "# Last.fm (to scrobble): https://www.last.fm/api/account/create",
    "LASTFM_API_KEY=your-lastfm-api-key",
    "LASTFM_SHARED_SECRET=your-lastfm-shared-secret",
    "",
    "# Twitch (optional, for stream times and VOD links): https://dev.twitch.tv/console/apps",
    "TWITCH_CLIENT_ID=your-twitch-client-id",
    "TWITCH_CLIENT_SECRET=your-twitch-client-secret",
    "",
  ].join("\r\n");
}
