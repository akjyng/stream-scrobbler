/** Collects pushed audio batches into one clip on request (no DOM APIs). */
import { takeFrames } from "./pcm.js";

interface Pending {
  readonly need: number;
  readonly chunks: Float32Array[][];
  frames: number;
  startedAt: number | undefined;
  readonly resolve: (r: { channels: Float32Array[]; sampleRate: number; startedAt: number }) => void;
  readonly reject: (e: Error) => void;
  readonly sampleRate: number;
}

export class ChunkRecorder {
  private pending: Pending | undefined;

  constructor(private readonly now: () => number = Date.now) {}

  get recording(): boolean {
    return this.pending !== undefined;
  }

  /** Start collecting `seconds` of audio at `sampleRate` (the rate batches will arrive at). */
  record(seconds: number, sampleRate: number): Promise<{ channels: Float32Array[]; sampleRate: number; startedAt: number }> {
    this.cancel("superseded by a new recording");
    return new Promise((resolve, reject) => {
      this.pending = { need: Math.ceil(seconds * sampleRate), chunks: [], frames: 0, startedAt: undefined, resolve, reject, sampleRate };
    });
  }

  /** Feed one batch (per-channel sample blocks) that has just finished arriving. */
  push(channels: Float32Array[], sampleRate: number): void {
    const p = this.pending;
    if (!p) return;
    const frames = channels[0]?.length ?? 0;
    // The batch just ended, so it started `frames` samples ago.
    p.startedAt ??= this.now() - (frames / sampleRate) * 1000;
    p.chunks.push(channels);
    p.frames += frames;
    if (p.frames >= p.need) {
      this.pending = undefined;
      p.resolve({ channels: takeFrames(p.chunks, p.need), sampleRate: p.sampleRate, startedAt: p.startedAt });
    }
  }

  cancel(reason: string): void {
    const p = this.pending;
    this.pending = undefined;
    p?.reject(new Error(reason));
  }
}
