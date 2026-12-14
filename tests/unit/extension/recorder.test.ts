import { describe, expect, it } from "vitest";
import { ChunkRecorder } from "../../../extension/src/lib/recorder.js";

describe("ChunkRecorder", () => {
  it("ignores audio until asked, then resolves with exactly the requested frames", async () => {
    let now = 10_000;
    const rec = new ChunkRecorder(() => now);
    rec.push([new Float32Array(100)], 1000);
    const p = rec.record(0.25, 1000);
    now = 10_100;
    rec.push([new Float32Array([1, 2, 3, ...new Array<number>(97).fill(0)])], 1000);
    now = 10_200;
    rec.push([new Float32Array(200)], 1000);
    const r = await p;
    expect(r.channels[0]?.length).toBe(250);
    expect(r.channels[0]?.slice(0, 3)).toEqual(new Float32Array([1, 2, 3]));
    expect(r.sampleRate).toBe(1000);
    // first batch arrived at 10 100 and lasted 100 ms, so it started at 10 000
    expect(r.startedAt).toBe(10_000);
    expect(rec.recording).toBe(false);
  });

  it("cancel() rejects a recording in progress", async () => {
    const rec = new ChunkRecorder(() => 0);
    const p = rec.record(1, 1000);
    rec.cancel("stopped");
    await expect(p).rejects.toThrow("stopped");
  });
});
