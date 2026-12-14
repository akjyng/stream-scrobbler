/** Sample conversion helpers (no DOM APIs, so they run under Node tests). */

/** Float samples in [-1, 1] → 16-bit signed integers, clipping out-of-range values; NaN → 0. */
export function floatToInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i] ?? 0;
    if (Number.isNaN(s)) continue;
    const c = Math.max(-1, Math.min(1, s));
    out[i] = c < 0 ? Math.round(c * 32768) : Math.round(c * 32767);
  }
  return out;
}

/** Join chunks (each an array of per-channel sample blocks) and take up to `frames` frames. */
export function takeFrames(chunks: readonly (readonly Float32Array[])[], frames: number): Float32Array[] {
  const channels = chunks[0]?.length ?? 0;
  const available = chunks.reduce((n, c) => n + (c[0]?.length ?? 0), 0);
  const total = Math.min(frames, available);
  const out = Array.from({ length: channels }, () => new Float32Array(total));
  let offset = 0;
  for (const chunk of chunks) {
    if (offset >= total) break;
    const n = Math.min(chunk[0]?.length ?? 0, total - offset);
    for (let ch = 0; ch < channels; ch++) out[ch]?.set((chunk[ch] ?? new Float32Array(0)).subarray(0, n), offset);
    offset += n;
  }
  return out;
}

/** Per-channel blocks → one interleaved block (L R L R …). */
export function interleave(channels: readonly Float32Array[]): Float32Array {
  const first = channels[0];
  if (channels.length === 1 && first) return first;
  const frames = Math.min(...channels.map((c) => c.length));
  const out = new Float32Array(frames * channels.length);
  for (let i = 0; i < frames; i++) {
    for (let ch = 0; ch < channels.length; ch++) out[i * channels.length + ch] = channels[ch]?.[i] ?? 0;
  }
  return out;
}

/** Root-mean-square level over all channels, 0 (silence) to 1 (full scale). */
export function rmsLevel(channels: readonly Float32Array[]): number {
  let sum = 0;
  let n = 0;
  for (const c of channels) {
    for (const s of c) sum += s * s;
    n += c.length;
  }
  return n === 0 ? 0 : Math.sqrt(sum / n);
}

/** Below -60 dBFS RMS: a muted player, an ad break on another element, or a stalled stream. */
export const SILENCE_RMS = 0.001;

export function isSilent(channels: readonly Float32Array[]): boolean {
  return rmsLevel(channels) < SILENCE_RMS;
}
