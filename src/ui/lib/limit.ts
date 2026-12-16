export interface RequestLimit {
  window: "hourly" | "daily";
  used: number;
  max: number;
  /** When the next request is allowed (UTC ms), if none is left. */
  until: number | null;
  /** It is the daily cap from Settings. */
  yours: boolean;
}

/** What to say about a request limit that is used up, or nearly. `time` formats a UTC time in ms. */
export function limitText(provider: string, l: RequestLimit, time: (ms: number) => string): string {
  const span = l.window === "daily" ? "24 hours" : "hour";
  const raise = l.yours ? " To use more, raise the daily request cap under Settings, if your plan covers it." : "";
  if (l.until !== null) {
    return `Not recognising songs: ${provider} has used all ${String(l.max)} requests allowed in ${l.window === "daily" ? "" : "an "}${span}. Requests free up again from ${time(l.until)}.${raise}`;
  }
  const left = l.max - l.used;
  return `Nearly at the limit: ${provider} has used ${String(l.used)} of ${String(l.max)} requests in the last ${span}. Recognition stops after ${String(left)} more.${raise}`;
}
