import type { AudioClip, AudioRequirements } from "@stream-scrobbler/provider-api";

export interface PcmFormat {
  readonly sampleRate: number;
  readonly channels: 1 | 2;
}

function frameCount(seconds: number, sampleRate: number): number {
  return Math.round(seconds * sampleRate);
}

/** Interleaved 16-bit PCM silence. */
export function silence(seconds: number, format: PcmFormat): Int16Array {
  return new Int16Array(frameCount(seconds, format.sampleRate) * format.channels);
}

/** Interleaved 16-bit PCM sine tone, the same on every channel. `amplitude` is 0..1 of full scale. */
export function sine(
  frequencyHz: number,
  seconds: number,
  format: PcmFormat & { readonly amplitude?: number },
): Int16Array {
  const frames = frameCount(seconds, format.sampleRate);
  const peak = Math.round((format.amplitude ?? 0.5) * 32767);
  const pcm = new Int16Array(frames * format.channels);
  for (let i = 0; i < frames; i++) {
    const v = Math.round(peak * Math.sin((2 * Math.PI * frequencyHz * i) / format.sampleRate));
    for (let ch = 0; ch < format.channels; ch++) pcm[i * format.channels + ch] = v;
  }
  return pcm;
}

/**
 * A clip in the format a manifest asks for, of its default clip length.
 * `kind` "tone" is a 440 Hz sine; neither kind should be recognised as a song.
 */
export function clipFor(audio: AudioRequirements, kind: "silence" | "tone", capturedAt = Date.now()): AudioClip {
  const seconds = audio.clipLengthSec.default;
  const format = { sampleRate: audio.sampleRate, channels: audio.channels };
  return {
    pcm: kind === "silence" ? silence(seconds, format) : sine(440, seconds, format),
    sampleRate: audio.sampleRate,
    channels: audio.channels,
    capturedAt,
  };
}
