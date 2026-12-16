/** Which tab to start listening to without being asked. Pure, so it can be unit-tested. */
import { channelFromUrl } from "./channel.js";

export interface TabInfo {
  readonly id: number;
  readonly url: string;
  readonly active: boolean;
}

/** A channel the user stopped listening to: left alone until its tab moves on. */
export interface Dismissed {
  readonly tabId: number;
  readonly channel: string;
}

export interface AutoInput {
  readonly enabled: boolean;
  /** Only these channels; empty means every channel. */
  readonly channels: readonly string[];
  readonly listening: boolean;
  readonly dismissed: readonly Dismissed[];
  readonly tabs: readonly TabInfo[];
}

export function pickTab(input: AutoInput): TabInfo | undefined {
  if (!input.enabled || input.listening) return undefined;
  const usable = input.tabs.filter((t) => {
    const channel = channelFromUrl(t.url);
    if (channel === undefined) return false;
    if (input.channels.length > 0 && !input.channels.includes(channel)) return false;
    return !input.dismissed.some((d) => d.tabId === t.id && d.channel === channel);
  });
  return usable.find((t) => t.active) ?? usable[0];
}

export function stillDismissed(dismissed: readonly Dismissed[], tabs: readonly TabInfo[]): Dismissed[] {
  return dismissed.filter((d) => tabs.some((t) => t.id === d.tabId && channelFromUrl(t.url) === d.channel));
}

/** Channel names from what the user typed: names, @names or links. */
export function parseChannels(text: string): string[] {
  const found = text.split(/[\s,;]+/).flatMap((part) => {
    if (part === "") return [];
    const channel = channelFromUrl(part.includes("/") ? part : `https://www.twitch.tv/${part.replace(/^@/, "")}`);
    return channel === undefined ? [] : [channel];
  });
  return [...new Set(found)];
}
