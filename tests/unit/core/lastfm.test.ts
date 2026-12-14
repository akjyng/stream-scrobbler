import { describe, expect, it } from "vitest";
import {
  apiSig, LASTFM_BATCH_SIZE, MAX_SCROBBLE_AGE_SEC, parseScrobbleResponse, scrobbleBatches, scrobbleParams, timestampProblem, type ScrobbleItem,
} from "../../../src/core/lastfm.js";

describe("apiSig", () => {
  // Expected values computed independently with Python's hashlib (sorted name+value, secret, md5 hex).
  it("signs sorted name+value pairs followed by the secret", () => {
    expect(apiSig({ token: "tok456", method: "auth.getSession", api_key: "abc123" }, "secret789")).toBe("be87f72a198902bffdc0c6d3783ee5b0");
  });
  it("encodes UTF-8 and sorts array-style keys", () => {
    const params = {
      api_key: "k", method: "track.scrobble", sk: "s",
      "artist[0]": "Sigur Rós", "track[0]": "Hoppípolla", "timestamp[0]": "1765745563",
      "artist[1]": "B", "track[1]": "T", "timestamp[1]": "1765745800",
    };
    expect(apiSig(params, "sh")).toBe("97e70357c97ef8136bf68827dce7579a");
  });
  it("leaves format and callback out of the signature", () => {
    const base = { token: "tok456", method: "auth.getSession", api_key: "abc123" };
    expect(apiSig({ ...base, format: "json", callback: "cb" }, "secret789")).toBe(apiSig(base, "secret789"));
  });
});

describe("timestampProblem", () => {
  const now = Date.UTC(2026, 11, 14, 12, 0, 0);
  it("accepts recent starts", () => {
    expect(timestampProblem(now - 3_600_000, now)).toBeUndefined();
    expect(timestampProblem(now - (MAX_SCROBBLE_AGE_SEC - 60) * 1000, now)).toBeUndefined();
  });
  it("flags starts older than Last.fm accepts", () => {
    expect(timestampProblem(now - (MAX_SCROBBLE_AGE_SEC + 60) * 1000, now)).toMatch(/older than 14 days/);
  });
  it("flags starts in the future", () => {
    expect(timestampProblem(now + 10 * 60_000, now)).toMatch(/in the future/);
  });
});

const item = (n: number, extra: Partial<ScrobbleItem> = {}): ScrobbleItem => ({
  id: `p${String(n)}`, artist: `A${String(n)}`, title: `T${String(n)}`, startedAt: 1_765_745_563_000 + n * 1000, ...extra,
});

describe("scrobbleParams", () => {
  it("sends the start time in Unix seconds, and album and duration when known", () => {
    expect(scrobbleParams([item(0, { album: "Alb", durationSec: 200.6 }), item(1)])).toEqual({
      "artist[0]": "A0", "track[0]": "T0", "timestamp[0]": "1765745563", "album[0]": "Alb", "duration[0]": "201",
      "artist[1]": "A1", "track[1]": "T1", "timestamp[1]": "1765745564",
    });
  });
  it("floors the start to whole seconds", () => {
    expect(scrobbleParams([item(0, { startedAt: 1_765_745_563_999 })])["timestamp[0]"]).toBe("1765745563");
  });
});

describe("scrobbleBatches", () => {
  it("splits into batches of at most 50", () => {
    const items = Array.from({ length: 120 }, (_, i) => item(i));
    expect(scrobbleBatches(items).map((b) => b.length)).toEqual([50, 50, 20]);
    expect(LASTFM_BATCH_SIZE).toBe(50);
  });
});

describe("parseScrobbleResponse", () => {
  const scrobble = (code: string, text = "") => ({ artist: { corrected: "0", "#text": "A" }, ignoredMessage: { code, "#text": text } });
  it("maps each result to its item in order: accepted or ignored with the reason", () => {
    const body = { scrobbles: { "@attr": { accepted: 1, ignored: 2 }, scrobble: [scrobble("0"), scrobble("1", "Artist filtered"), scrobble("5")] } };
    expect(parseScrobbleResponse(body, [item(0), item(1), item(2)])).toEqual([
      { id: "p0", outcome: "accepted" },
      { id: "p1", outcome: "ignored", code: 1, reason: "Last.fm ignored it: artist was filtered (Artist filtered)", retry: false },
      { id: "p2", outcome: "ignored", code: 5, reason: "Last.fm ignored it: daily scrobble limit reached", retry: true },
    ]);
  });
  it("accepts a single result given as an object, and numeric codes", () => {
    const body = { scrobbles: { "@attr": { accepted: 0, ignored: 1 }, scrobble: { ignoredMessage: { code: 3, "#text": "" } } } };
    expect(parseScrobbleResponse(body, [item(0)])).toEqual([
      { id: "p0", outcome: "ignored", code: 3, reason: "Last.fm ignored it: start time too far in the past", retry: false },
    ]);
  });
  it("treats an unexpected shape or a count mismatch as unknown (not as accepted)", () => {
    expect(parseScrobbleResponse({ nope: 1 }, [item(0)])).toEqual([{ id: "p0", outcome: "unknown" }]);
    const body = { scrobbles: { scrobble: [scrobble("0")] } };
    expect(parseScrobbleResponse(body, [item(0), item(1)])).toEqual([{ id: "p0", outcome: "unknown" }, { id: "p1", outcome: "unknown" }]);
  });
});
