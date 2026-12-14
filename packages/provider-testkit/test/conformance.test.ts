import { describe, expect, it } from "vitest";
import { defineProvider, type RecognitionProvider } from "@stream-scrobbler/provider-api";
import { createFakeProvider } from "@stream-scrobbler/provider-fake";
import { checkConformance } from "@stream-scrobbler/provider-testkit";

const fast = { timeoutMs: 100 };
const paths = async (p: RecognitionProvider) => (await checkConformance(p, fast)).map((x) => x.path);

describe("checkConformance", () => {
  it("passes a well-behaved provider", async () => {
    expect(await checkConformance(createFakeProvider(), fast)).toEqual([]);
  });

  it("passes a provider that returns a typed error for silence", async () => {
    const p = createFakeProvider({ fallback: { kind: "error", reason: "auth", message: "no key" } });
    expect(await checkConformance(p, fast)).toEqual([]);
  });

  it("reports an invalid manifest", async () => {
    const p = createFakeProvider({ manifest: { id: "Not Valid" } });
    expect(await paths(p)).toContain("manifest.id");
  });

  it("reports an API version the testkit does not check", async () => {
    const p = createFakeProvider({ manifest: { apiVersion: 99 } });
    expect(await paths(p)).toContain("manifest.apiVersion");
  });

  it("reports a provider whose create() rejects", async () => {
    const good = createFakeProvider();
    const p = defineProvider({ manifest: good.manifest, create: () => Promise.reject(new Error("bad config")) });
    expect(await paths(p)).toContain("create");
  });

  it("reports a provider that throws on recognise", async () => {
    expect(await paths(createFakeProvider({ fallback: { throw: "boom" } }))).toContain("recognise");
  });

  it("reports a provider that matches silence", async () => {
    const p = createFakeProvider({ fallback: { kind: "match", track: { artist: "A", title: "T" } } });
    expect(await paths(p)).toContain("recognise.silence");
  });

  it("reports an invalid result", async () => {
    const p = createFakeProvider({ fallback: { kind: "error", reason: "oops", message: "m" } as never });
    expect(await paths(p)).toContain("recognise.result.reason");
  });

  it("reports a provider that ignores abort", async () => {
    const good = createFakeProvider();
    const p = defineProvider({
      manifest: good.manifest,
      create: () => Promise.resolve({ recognise: () => new Promise(() => undefined) }),
    });
    const found = await paths(p);
    expect(found).toContain("recognise");
    expect(found).toContain("abort");
  });

  it("passes required secrets as placeholder settings unless given", async () => {
    const p = createFakeProvider({ manifest: { settings: [{ key: "token", label: "Token", required: true, type: "secret" }] } });
    await checkConformance(p, fast);
    expect(p.contexts[0]?.settings).toEqual({ token: "test-token" });
    await checkConformance(p, { ...fast, settings: { token: "real" } });
    expect(p.contexts[1]?.settings).toEqual({ token: "real" });
  });
});
