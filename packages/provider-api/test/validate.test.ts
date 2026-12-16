import { describe, expect, it } from "vitest";
import {
  PROVIDER_API_VERSION,
  validateManifest,
  validateResult,
  type ProviderManifest,
} from "@stream-scrobbler/provider-api";

const valid: ProviderManifest = {
  id: "good-provider",
  name: "Good",
  version: "1.2.3",
  apiVersion: PROVIDER_API_VERSION,
  description: "A valid manifest.",
  official: true,
  audio: { sampleRate: 44100, channels: 1, clipLengthSec: { min: 5, max: 12, default: 10 } },
  limits: { minIntervalSec: 15, maxPerHour: 200, maxPerDay: 1000, billing: "per-request" },
  settings: [
    { key: "token", label: "API token", required: true, type: "secret" },
    { key: "cap", label: "Daily cap", required: false, type: "number", min: 0, max: 5000, default: 150 },
    { key: "mode", label: "Mode", required: false, type: "select", options: [{ value: "a", label: "A" }], default: "a" },
  ],
  capabilities: { songOffset: true, duration: true },
};

/** Deep-ish override helper: returns a copy of `valid` with `patch` applied to the top level. */
function withPatch(patch: Record<string, unknown>): unknown {
  return { ...valid, ...patch };
}

describe("validateManifest", () => {
  it("accepts a valid manifest", () => {
    expect(validateManifest(valid)).toEqual([]);
  });

  it.each([
    ["not an object", null, "manifest"],
    ["id with capitals", withPatch({ id: "Bad" }), "id"],
    ["id with spaces", withPatch({ id: "a b" }), "id"],
    ["empty name", withPatch({ name: " " }), "name"],
    ["non-semver version", withPatch({ version: "1.2" }), "version"],
    ["fractional apiVersion", withPatch({ apiVersion: 1.5 }), "apiVersion"],
    ["missing description", withPatch({ description: undefined }), "description"],
    ["official not boolean", withPatch({ official: "yes" }), "official"],
    ["sample rate too low", withPatch({ audio: { ...valid.audio, sampleRate: 4000 } }), "audio.sampleRate"],
    ["three channels", withPatch({ audio: { ...valid.audio, channels: 3 } }), "audio.channels"],
    ["clip min above max", withPatch({ audio: { ...valid.audio, clipLengthSec: { min: 12, max: 5, default: 8 } } }), "audio.clipLengthSec"],
    ["clip default outside range", withPatch({ audio: { ...valid.audio, clipLengthSec: { min: 5, max: 12, default: 20 } } }), "audio.clipLengthSec.default"],
    ["negative interval", withPatch({ limits: { ...valid.limits, minIntervalSec: -1 } }), "limits.minIntervalSec"],
    ["zero hourly cap", withPatch({ limits: { ...valid.limits, maxPerHour: 0 } }), "limits.maxPerHour"],
    ["unknown billing", withPatch({ limits: { ...valid.limits, billing: "monthly" } }), "limits.billing"],
    ["capabilities missing", withPatch({ capabilities: undefined }), "capabilities"],
    ["settings not an array", withPatch({ settings: {} }), "settings"],
    ["duplicate setting keys", withPatch({ settings: [valid.settings[0], valid.settings[0]] }), "settings[1].key"],
    ["unknown setting type", withPatch({ settings: [{ key: "x", label: "X", required: false, type: "date" }] }), "settings[0].type"],
    ["select without options", withPatch({ settings: [{ key: "x", label: "X", required: false, type: "select", options: [] }] }), "settings[0].options"],
    ["select default not an option", withPatch({ settings: [{ key: "x", label: "X", required: false, type: "select", options: [{ value: "a", label: "A" }], default: "b" }] }), "settings[0].default"],
    ["number default above max", withPatch({ settings: [{ key: "x", label: "X", required: false, type: "number", max: 5, default: 9 }] }), "settings[0].default"],
    ["boolean default wrong type", withPatch({ settings: [{ key: "x", label: "X", required: false, type: "boolean", default: "true" }] }), "settings[0].default"],
  ])("rejects %s", (_name, manifest, path) => {
    const problems = validateManifest(manifest);
    expect(problems.map((p) => p.path)).toContain(path);
  });
});

describe("validateResult", () => {
  it.each([
    ["no-match", { kind: "no-match" }],
    ["minimal match", { kind: "match", track: { artist: "A", title: "T" } }],
    [
      "full match",
      {
        kind: "match",
        track: {
          artist: "A", title: "T", album: "Al", releaseYear: 1999, songOffsetSec: 31.5, durationSec: 200,
          providerTrackId: "x1", isrc: "USAAA9900001", links: [{ label: "Listen", url: "https://example.com" }], notes: ["n"],
        },
      },
    ],
    ["error with retry", { kind: "error", reason: "rate-limited", message: "slow", retryAfterSec: 30 }],
  ])("accepts %s", (_name, result) => {
    expect(validateResult(result)).toEqual([]);
  });

  it.each([
    ["undefined", undefined, "result"],
    ["unknown kind", { kind: "maybe" }, "kind"],
    ["match without track", { kind: "match" }, "track"],
    ["empty artist", { kind: "match", track: { artist: "", title: "T" } }, "track.artist"],
    ["negative song offset", { kind: "match", track: { artist: "A", title: "T", songOffsetSec: -3 } }, "track.songOffsetSec"],
    ["infinite duration", { kind: "match", track: { artist: "A", title: "T", durationSec: Infinity } }, "track.durationSec"],
    ["zero duration", { kind: "match", track: { artist: "A", title: "T", durationSec: 0 } }, "track.durationSec"],
    ["cover that isn't text", { kind: "match", track: { artist: "A", title: "T", artworkUrl: 5 } }, "track.artworkUrl"],
    ["link without url", { kind: "match", track: { artist: "A", title: "T", links: [{ label: "x" }] } }, "track.links[0].url"],
    ["unknown error reason", { kind: "error", reason: "oops", message: "m" }, "reason"],
    ["error without message", { kind: "error", reason: "auth" }, "message"],
    ["negative retryAfter", { kind: "error", reason: "rate-limited", message: "m", retryAfterSec: -1 }, "retryAfterSec"],
  ])("rejects %s", (_name, result, path) => {
    expect(validateResult(result).map((p) => p.path)).toContain(path);
  });
});
