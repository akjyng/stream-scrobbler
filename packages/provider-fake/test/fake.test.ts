import { describe, expect, it } from "vitest";
import { PROVIDER_API_VERSION, validateManifest, type AudioClip, type ProviderContext } from "@stream-scrobbler/provider-api";
import fakeProvider, { createFakeProvider } from "@stream-scrobbler/provider-fake";

const ctx: ProviderContext = { settings: {}, fetch: globalThis.fetch, log: () => undefined };
const clip: AudioClip = { pcm: new Int16Array(16000), sampleRate: 16000, channels: 1, capturedAt: 1_700_000_000_000 };
const opts = () => ({ signal: new AbortController().signal });
const match = { kind: "match", track: { artist: "A", title: "T", songOffsetSec: 12 } } as const;

describe("fake provider", () => {
  it("default export has a valid manifest for the current API and never matches", async () => {
    expect(validateManifest(fakeProvider.manifest)).toEqual([]);
    expect(fakeProvider.manifest.id).toBe("fake");
    expect(fakeProvider.manifest.apiVersion).toBe(PROVIDER_API_VERSION);
    const inst = await fakeProvider.create(ctx);
    await expect(inst.recognise(clip, opts())).resolves.toEqual({ kind: "no-match" });
  });

  it("plays its script in order, then the fallback", async () => {
    const fake = createFakeProvider({ script: [match, { kind: "no-match" }], fallback: { kind: "error", reason: "transient", message: "done" } });
    const inst = await fake.create(ctx);
    expect(await inst.recognise(clip, opts())).toEqual(match);
    expect(await inst.recognise(clip, opts())).toEqual({ kind: "no-match" });
    expect(await inst.recognise(clip, opts())).toEqual({ kind: "error", reason: "transient", message: "done" });
  });

  it("records the clips and contexts it received", async () => {
    const fake = createFakeProvider();
    const inst = await fake.create({ ...ctx, settings: { token: "t" } });
    await inst.recognise(clip, opts());
    expect(fake.received).toEqual([clip]);
    expect(fake.contexts[0]?.settings).toEqual({ token: "t" });
  });

  it("can throw, to simulate a misbehaving provider", async () => {
    const inst = await createFakeProvider({ script: [{ throw: "boom" }] }).create(ctx);
    await expect(inst.recognise(clip, opts())).rejects.toThrow("boom");
  });

  it("can hang until aborted, then rejects with the abort reason", async () => {
    const inst = await createFakeProvider({ script: [{ hang: true }] }).create(ctx);
    const ac = new AbortController();
    const pending = inst.recognise(clip, { signal: ac.signal });
    ac.abort(new Error("timeout"));
    await expect(pending).rejects.toThrow("timeout");
  });

  it("can delay a result, and still honours abort during the delay", async () => {
    const inst = await createFakeProvider({ script: [{ delayMs: 5, result: match }, { delayMs: 10_000, result: match }] }).create(ctx);
    await expect(inst.recognise(clip, opts())).resolves.toEqual(match);
    const ac = new AbortController();
    const pending = inst.recognise(clip, { signal: ac.signal });
    ac.abort(new Error("cancelled"));
    await expect(pending).rejects.toThrow("cancelled");
  });

  it("accepts manifest overrides, merging nested sections", () => {
    const fake = createFakeProvider({
      manifest: { id: "fake-no-offset", capabilities: { songOffset: false }, audio: { sampleRate: 44100 } },
    });
    expect(fake.manifest.id).toBe("fake-no-offset");
    expect(fake.manifest.capabilities).toEqual({ songOffset: false, duration: false });
    expect(fake.manifest.audio.sampleRate).toBe(44100);
    expect(fake.manifest.audio.channels).toBe(1);
    expect(validateManifest(fake.manifest)).toEqual([]);
  });

  it("counts disposals", async () => {
    const fake = createFakeProvider();
    const inst = await fake.create(ctx);
    await inst.dispose?.();
    expect(fake.disposed).toBe(1);
  });
});
