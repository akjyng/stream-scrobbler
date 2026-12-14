import { describe, expect, it } from "vitest";
import { clipFor, silence, sine } from "@stream-scrobbler/provider-testkit";

describe("audio helpers", () => {
  it("silence has rate × seconds × channels zero samples", () => {
    const pcm = silence(0.5, { sampleRate: 16000, channels: 2 });
    expect(pcm).toBeInstanceOf(Int16Array);
    expect(pcm.length).toBe(16000);
    expect(pcm.every((s) => s === 0)).toBe(true);
  });

  it("sine is non-silent, within amplitude, and identical across channels", () => {
    const pcm = sine(440, 0.1, { sampleRate: 8000, channels: 2, amplitude: 0.5 });
    expect(pcm.length).toBe(1600);
    const max = Math.max(...Array.from(pcm, Math.abs));
    expect(max).toBeGreaterThan(15000);
    expect(max).toBeLessThanOrEqual(Math.round(0.5 * 32767));
    for (let i = 0; i < pcm.length; i += 2) expect(pcm[i]).toBe(pcm[i + 1]);
  });

  it("clipFor builds a clip in a manifest's format with its default length", () => {
    const c = clipFor({ sampleRate: 44100, channels: 1, clipLengthSec: { min: 5, max: 12, default: 10 } }, "silence", 123);
    expect(c).toMatchObject({ sampleRate: 44100, channels: 1, capturedAt: 123 });
    expect(c.pcm.length).toBe(441000);
  });
});
