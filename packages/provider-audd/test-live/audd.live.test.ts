/**
 * Opt-in live check (npm run test:live). Spends ONE AudD request: a silent clip, which should
 * come back as a normal "no match". Uses SCROBBLER_PROVIDER_AUDD_API_TOKEN, or AudD's public
 * "test" token (10 requests a day) when it isn't set.
 */
import { describe, expect, it } from "vitest";
import { silence } from "@stream-scrobbler/provider-testkit";
import provider from "../src/index.js";

describe("AudD live", () => {
  it("answers a silent clip with a valid no-match (or a clear auth/quota error)", async () => {
    const instance = await provider.create({
      settings: { apiToken: process.env.SCROBBLER_PROVIDER_AUDD_API_TOKEN ?? "test" },
      fetch,
      log: () => undefined,
    });
    const result = await instance.recognise(
      { pcm: silence(5, { sampleRate: 44100, channels: 1 }), sampleRate: 44100, channels: 1, capturedAt: Date.now() },
      { signal: AbortSignal.timeout(20_000) },
    );
    console.log("AudD live result:", JSON.stringify(result));
    if (result.kind === "error") expect(["auth", "quota", "bad-input"]).toContain(result.reason);
    else expect(result.kind).toBe("no-match");
  }, 30_000);
});
