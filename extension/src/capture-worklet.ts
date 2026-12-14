/**
 * AudioWorklet that forwards raw samples to the offscreen document in ~4096-frame batches.
 * Runs in the AudioWorkletGlobalScope, whose types TypeScript's DOM lib doesn't include.
 */
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
  abstract process(inputs: Float32Array[][]): boolean;
}
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;

const BATCH_FRAMES = 4096;

class CaptureProcessor extends AudioWorkletProcessor {
  private batch: Float32Array[][] = [];
  private frames = 0;

  override process(inputs: Float32Array[][]): boolean {
    const input = inputs[0];
    if (input && input.length > 0 && (input[0]?.length ?? 0) > 0) {
      this.batch.push(input.map((ch) => ch.slice()));
      this.frames += input[0]?.length ?? 0;
      if (this.frames >= BATCH_FRAMES) {
        const channels = this.batch[0]?.length ?? 0;
        const out = Array.from({ length: channels }, () => new Float32Array(this.frames));
        let offset = 0;
        for (const block of this.batch) {
          for (let ch = 0; ch < channels; ch++) out[ch]?.set(block[ch] ?? new Float32Array(0), offset);
          offset += block[0]?.length ?? 0;
        }
        this.port.postMessage(out, out.map((c) => c.buffer));
        this.batch = [];
        this.frames = 0;
      }
    }
    return true;
  }
}

registerProcessor("capture-processor", CaptureProcessor);
