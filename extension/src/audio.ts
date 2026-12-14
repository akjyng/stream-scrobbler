/** Browser audio helpers shared by the Chrome and Firefox builds. */
import { floatToInt16, interleave } from "./lib/pcm.js";
import type { CaptureConfig } from "./lib/upload.js";

/** Resample and mix to the provider's format with the browser's own resampler, then 16-bit PCM. */
export async function convertClip(channels: Float32Array[], fromRate: number, config: CaptureConfig): Promise<Int16Array> {
  const frames = channels[0]?.length ?? 0;
  const buffer = new AudioBuffer({ length: Math.max(1, frames), numberOfChannels: Math.max(1, channels.length), sampleRate: fromRate });
  channels.forEach((c, i) => {
    buffer.copyToChannel(new Float32Array(c), i);
  });
  const outFrames = Math.max(1, Math.round((frames * config.sampleRate) / fromRate));
  const offline = new OfflineAudioContext(config.channels, outFrames, config.sampleRate);
  const src = offline.createBufferSource();
  src.buffer = buffer;
  src.connect(offline.destination);
  src.start();
  const rendered = await offline.startRendering();
  const out = Array.from({ length: rendered.numberOfChannels }, (_, i) => rendered.getChannelData(i));
  return floatToInt16(interleave(out));
}
