import { describe, expect, it } from "vitest";
import { trayItems, trayTooltip, type TrayState } from "../../../src/desktop/tray-model.js";

const state: TrayState = { pending: 3, approved: 2, provider: { active: "audd", state: "ready" }, lastfmConnected: true, openAtLogin: false, update: null };
const labels = (s: TrayState) => trayItems(s).map((i) => (i.kind === "separator" ? "-" : i.label));

describe("trayItems", () => {
  it("puts the songs first, with counts", () => {
    expect(labels(state)).toEqual([
      "Songs to review (3)",
      "Queued for Last.fm (2)",
      "-",
      "Recognition: audd, ready",
      "Copy pairing token",
      "Settings",
      "Open data folder",
      "Start with Windows",
      "-",
      "Restart",
      "Quit",
    ]);
  });

  it("opens the matching list", () => {
    const actions = trayItems(state).flatMap((i) => (i.kind === "action" ? [i.id] : []));
    expect(actions.slice(0, 2)).toEqual(["open-pending", "open-approved"]);
  });

  it("drops zero counts and says when Last.fm isn't connected", () => {
    expect(labels({ ...state, pending: 0, approved: 0, lastfmConnected: false }).slice(0, 2)).toEqual(["Songs to review", "Queued for Last.fm (not connected)"]);
  });

  it("keeps the count when songs are queued but Last.fm isn't connected", () => {
    expect(labels({ ...state, lastfmConnected: false })[1]).toBe("Queued for Last.fm (2, not connected)");
  });

  it("says when no provider is active", () => {
    expect(labels({ ...state, provider: { active: null, state: "none" } })[3]).toBe("Recognition: none chosen");
  });

  it("offers a new version first", () => {
    expect(labels({ ...state, update: "0.3.0" }).slice(0, 3)).toEqual(["Get version 0.3.0", "-", "Songs to review (3)"]);
  });

  it("shows whether it starts with Windows", () => {
    expect(trayItems({ ...state, openAtLogin: true }).find((i) => i.kind === "toggle")).toMatchObject({ checked: true });
  });
});

describe("trayTooltip", () => {
  it("summarises what is waiting", () => {
    expect(trayTooltip(state)).toBe("Livestream Scrobbler: 3 to review, 2 queued");
    expect(trayTooltip({ ...state, pending: 0, approved: 0 })).toBe("Livestream Scrobbler: nothing waiting");
  });
});
