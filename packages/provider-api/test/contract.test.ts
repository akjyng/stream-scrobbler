import { describe, expect, expectTypeOf, it } from "vitest";
import {
  PROVIDER_API_VERSION,
  defineProvider,
  type AudioClip,
  type ProviderInstance,
  type RecognitionProvider,
  type RecognitionResult,
  type SettingField,
} from "@stream-scrobbler/provider-api";

// A minimal provider written exactly as a third-party package would write one.
const example = defineProvider({
  manifest: {
    id: "example",
    name: "Example",
    version: "0.1.0",
    apiVersion: PROVIDER_API_VERSION,
    description: "Recognises nothing.",
    official: true,
    audio: { sampleRate: 16000, channels: 1, clipLengthSec: { min: 5, max: 12, default: 10 } },
    limits: { minIntervalSec: 10, billing: "free" },
    settings: [
      { key: "apiKey", label: "API key", required: true, type: "secret" },
      { key: "region", label: "Region", required: false, type: "select", options: [{ value: "eu", label: "EU" }], default: "eu" },
    ],
    capabilities: { songOffset: false, duration: false },
  },
  create: () => Promise.resolve({ recognise: () => Promise.resolve({ kind: "no-match" }) }),
});

describe("provider-api contract", () => {
  it("exposes API version 1", () => {
    expect(PROVIDER_API_VERSION).toBe(1);
  });

  it("defineProvider returns the provider unchanged and typed", () => {
    expectTypeOf(example).toEqualTypeOf<RecognitionProvider>();
    expect(example.manifest.id).toBe("example");
  });

  it("a created instance recognises a clip", async () => {
    const instance: ProviderInstance = await example.create({
      settings: { apiKey: "k" },
      fetch: globalThis.fetch,
      log: () => undefined,
    });
    const clip: AudioClip = { pcm: new Int16Array(160), sampleRate: 16000, channels: 1, capturedAt: 0 };
    const result = await instance.recognise(clip, { signal: new AbortController().signal });
    expect(result).toEqual({ kind: "no-match" });
  });

  it("narrows results by kind", () => {
    const r = { kind: "error", reason: "rate-limited", message: "slow down", retryAfterSec: 30 } as RecognitionResult;
    if (r.kind === "error") expectTypeOf(r.reason).toEqualTypeOf<
      "rate-limited" | "quota" | "auth" | "unavailable" | "bad-input" | "transient"
    >();
    if (r.kind === "match") expectTypeOf(r.track.artist).toBeString();
  });

  it("setting fields are a discriminated union by type", () => {
    const f = { key: "n", label: "N", required: false, type: "number", min: 1 } as SettingField;
    if (f.type === "number") expectTypeOf(f.min).toEqualTypeOf<number | undefined>();
  });
});
