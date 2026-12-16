/** What the tray icon shows, kept free of Electron so it can be tested. */

export interface TrayState {
  /** Plays waiting for review. */
  readonly pending: number;
  /** Plays approved but not sent to Last.fm yet. */
  readonly approved: number;
  readonly provider: { readonly active: string | null; readonly state: string };
  readonly lastfmConnected: boolean;
  readonly openAtLogin: boolean;
  /** A newer version, if there is one. */
  readonly update: string | null;
}

export type TrayAction = "open-pending" | "open-approved" | "copy-token" | "open-settings" | "open-release" | "open-data" | "restart" | "quit";

export type TrayItem =
  | { readonly kind: "separator" }
  | { readonly kind: "info"; readonly label: string }
  | { readonly kind: "action"; readonly id: TrayAction; readonly label: string }
  | { readonly kind: "toggle"; readonly id: "open-at-login"; readonly label: string; readonly checked: boolean };

const withNotes = (label: string, notes: readonly string[]) => (notes.length === 0 ? label : `${label} (${notes.join(", ")})`);
const count = (n: number) => (n > 0 ? [String(n)] : []);

export function trayItems(s: TrayState): TrayItem[] {
  return [
    ...(s.update === null ? [] : [{ kind: "action", id: "open-release", label: `Get version ${s.update}` } as const, { kind: "separator" } as const]),
    { kind: "action", id: "open-pending", label: withNotes("Songs to review", count(s.pending)) },
    { kind: "action", id: "open-approved", label: withNotes("Queued for Last.fm", [...count(s.approved), ...(s.lastfmConnected ? [] : ["not connected"])]) },
    { kind: "separator" },
    { kind: "info", label: `Recognition: ${s.provider.active === null ? "none chosen" : `${s.provider.active}, ${s.provider.state}`}` },
    { kind: "action", id: "copy-token", label: "Copy pairing token" },
    { kind: "action", id: "open-settings", label: "Settings" },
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
