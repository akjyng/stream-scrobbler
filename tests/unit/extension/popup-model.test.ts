import { describe, expect, it } from "vitest";
import { popupView, type PopupInput } from "../../../extension/src/lib/popup-model.js";

const base: PopupInput = {
  hasToken: true,
  app: { kind: "ok", provider: "audd", providerState: "ready", toReview: 0 },
  tabChannel: "zajef77",
  session: undefined,
  lastText: undefined,
};

describe("popupView", () => {
  it("offers to start listening on a Twitch channel when the app is ready", () => {
    expect(popupView(base)).toMatchObject({
      app: { text: "Connected · audd ready", tone: "ok" },
      tab: "Twitch channel: zajef77",
      button: { label: "Start listening", action: "start", disabled: false },
      review: undefined,
    });
  });

  it("offers to stop when listening to this tab, and shows the latest result", () => {
    const v = popupView({ ...base, session: { tabId: 1, channel: "zajef77", thisTab: true }, lastText: "matched: A – B" });
    expect(v.button).toEqual({ label: "Stop listening", action: "stop", disabled: false });
    expect(v.status).toBe("matched: A – B");
  });

  it("says when another tab is being listened to; starting here switches", () => {
    const v = popupView({ ...base, session: { tabId: 2, channel: "other", thisTab: false } });
    expect(v.tab).toContain("Listening to other in another tab");
    expect(v.button).toEqual({ label: "Listen to this tab instead", action: "start", disabled: false });
  });

  it("can't start on a non-Twitch tab", () => {
    expect(popupView({ ...base, tabChannel: undefined }).button).toEqual({ label: "Start listening", action: "start", disabled: true });
    expect(popupView({ ...base, tabChannel: undefined }).tab).toBe("Open a Twitch channel to listen.");
  });

  it("can still stop from a non-Twitch tab", () => {
    expect(popupView({ ...base, tabChannel: undefined, session: { tabId: 2, channel: "x", thisTab: false } }).button).toEqual({
      label: "Stop listening", action: "stop", disabled: false,
    });
  });

  it("asks for the pairing token first", () => {
    const v = popupView({ ...base, hasToken: false, app: { kind: "unknown" } });
    expect(v.app).toEqual({ text: "Not set up: open settings (⚙) and paste the app's pairing token.", tone: "bad" });
    expect(v.button.disabled).toBe(true);
  });

  it("reports an unreachable app or a wrong token", () => {
    expect(popupView({ ...base, app: { kind: "unreachable", url: "http://127.0.0.1:8790" } }).app).toEqual({
      text: "The app isn't running at http://127.0.0.1:8790. Start it, then try again.", tone: "bad",
    });
    expect(popupView({ ...base, app: { kind: "bad-token" } }).app.tone).toBe("bad");
    expect(popupView({ ...base, app: { kind: "bad-token" } }).button.disabled).toBe(true);
  });

  it("warns when no provider is active or it isn't ready, but still allows starting", () => {
    expect(popupView({ ...base, app: { kind: "ok", provider: null, providerState: "none", toReview: 0 } })).toMatchObject({
      app: { text: "Connected · no recognition provider active", tone: "warn" },
      button: { disabled: false },
    });
    expect(popupView({ ...base, app: { kind: "ok", provider: "audd", providerState: "paused", toReview: 0 } }).app).toEqual({
      text: "Connected · audd paused", tone: "warn",
    });
  });

  it("shows how many plays wait for review", () => {
    expect(popupView({ ...base, app: { kind: "ok", provider: "audd", providerState: "ready", toReview: 3 } }).review).toBe("3 plays to review");
    expect(popupView({ ...base, app: { kind: "ok", provider: "audd", providerState: "ready", toReview: 1 } }).review).toBe("1 play to review");
  });
});

describe("popupView: request limit", () => {
  const app = { kind: "ok", provider: "audd", providerState: "ready", toReview: 0 } as const;
  it("warns before the limit and says when it is reached", () => {
    expect(popupView({ ...base, app: { ...app, limit: { used: 85, max: 100, reached: false } } }).app).toEqual({ text: "Connected · audd used 85 of 100 requests", tone: "warn" });
    expect(popupView({ ...base, app: { ...app, limit: { used: 100, max: 100, reached: true } } }).app).toMatchObject({ text: expect.stringMatching(/reached its limit of 100/) as string, tone: "warn" });
  });
});
