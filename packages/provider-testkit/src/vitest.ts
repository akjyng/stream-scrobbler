/**
 * Vitest wrapper: `describeConformance(provider, options)` registers one test that fails with
 * every conformance problem listed. Import from "@stream-scrobbler/provider-testkit/vitest".
 */
import { describe, expect, it } from "vitest";
import type { RecognitionProvider } from "@stream-scrobbler/provider-api";
import { checkConformance, type ConformanceOptions } from "./conformance.js";

export function describeConformance(provider: RecognitionProvider, options: ConformanceOptions = {}): void {
  describe(`provider conformance: ${provider.manifest.id}`, () => {
    it("follows the provider contract", async () => {
      expect(await checkConformance(provider, options)).toEqual([]);
    });
  });
}
