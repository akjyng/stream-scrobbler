import { describe, expect, it } from "vitest";
import { parseChannels, pickTab, stillDismissed, type AutoInput } from "../../../extension/src/lib/auto-listen.js";

const tab = (id: number, path: string, active = false) => ({ id, url: `https://www.twitch.tv/${path}`, active });
const base: AutoInput = { enabled: true, channels: [], listening: false, dismissed: [], tabs: [tab(1, "alpha"), tab(2, "beta", true)] };

describe("pickTab", () => {
  it("prefers the tab in front, else the first channel tab", () => {
    expect(pickTab(base)?.id).toBe(2);
    expect(pickTab({ ...base, tabs: [tab(1, "directory"), tab(3, "gamma")] })?.id).toBe(3);
  });
  it("does nothing when turned off or already listening", () => {
    expect(pickTab({ ...base, enabled: false })).toBeUndefined();
    expect(pickTab({ ...base, listening: true })).toBeUndefined();
  });
  it("only uses the listed channels, if any are listed", () => {
    expect(pickTab({ ...base, channels: ["alpha"] })?.id).toBe(1);
    expect(pickTab({ ...base, channels: ["zeta"] })).toBeUndefined();
  });
  it("leaves a channel alone after the user stopped it, until the tab moves on", () => {
    const dismissed = [{ tabId: 2, channel: "beta" }];
    expect(pickTab({ ...base, dismissed })?.id).toBe(1);
    expect(pickTab({ ...base, dismissed, tabs: [tab(2, "gamma")] })?.id).toBe(2);
  });
});

describe("stillDismissed", () => {
  it("forgets tabs that closed or went to another channel", () => {
    const dismissed = [{ tabId: 1, channel: "alpha" }, { tabId: 2, channel: "other" }, { tabId: 9, channel: "x" }];
    expect(stillDismissed(dismissed, base.tabs)).toEqual([{ tabId: 1, channel: "alpha" }]);
  });
});

describe("parseChannels", () => {
  it("reads names and links, separated by commas, spaces or lines", () => {
    expect(parseChannels("Alpha, https://www.twitch.tv/Beta\n@gamma  alpha")).toEqual(["alpha", "beta", "gamma"]);
  });
  it("drops what can't be a channel", () => {
    expect(parseChannels("not-a-channel!, ")).toEqual([]);
  });
});
