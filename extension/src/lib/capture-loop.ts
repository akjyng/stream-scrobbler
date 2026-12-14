/**
 * The capture loop shared by every browser: ask the app for the capture format, record one clip,
 * convert it, upload it, and decide when to go again. Browser-specific parts are injected.
 */
import { isSilent } from "./pcm.js";
import { nextCaptureDelayMs, type CaptureConfig, type ClipVerdict, type PcmClip } from "./upload.js";

export type { CaptureConfig } from "./upload.js";

export interface LoopDeps {
  getConfig(): Promise<CaptureConfig | ClipVerdict>;
  /** Record `seconds` of audio; `startedAt` is the wall-clock time of the first sample. */
  record(seconds: number): Promise<{ channels: Float32Array[]; sampleRate: number; startedAt: number }>;
  convert(channels: Float32Array[], fromRate: number, config: CaptureConfig): Promise<Int16Array>;
  upload(clip: PcmClip): Promise<ClipVerdict>;
  status(text: string): void;
  stopped(reason: string): void;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

/** Wait used after a config problem (the capture interval isn't known then). */
const CONFIG_RETRY_INTERVAL_SEC = 30;

export function statusText(verdict: ClipVerdict): string {
  switch (verdict.kind) {
    case "ok":
      if (verdict.outcome === "match") return `heard ${verdict.label ?? "a match"}`;
      if (verdict.outcome === "no-match") return `listening (no match in the last clip${verdict.label === undefined ? "" : `; ${verdict.label}`})`;
      return `provider error: ${verdict.label ?? "unknown"}`;
    case "wait":
      return `waiting: ${verdict.detail}`;
    case "retry":
      return `retrying: ${verdict.detail}`;
    case "fatal":
      return `stopped: ${verdict.detail}`;
  }
}

export class CaptureLoop {
  private timer: unknown;
  private failures = 0;
  /** Bumped on every start/stop so work from an earlier run is ignored. */
  private generation = 0;
  running = false;

  constructor(private readonly deps: LoopDeps) {}

  start(): void {
    this.stop();
    this.running = true;
    this.failures = 0;
    this.schedule(this.generation, 0);
  }

  stop(): void {
    this.generation += 1;
    this.running = false;
    if (this.timer !== undefined) this.deps.clearTimer(this.timer);
    this.timer = undefined;
  }

  private schedule(gen: number, ms: number): void {
    this.timer = this.deps.setTimer(() => {
      this.timer = undefined;
      void this.cycle(gen).catch((e: unknown) => {
        this.finish(gen, { kind: "retry", detail: e instanceof Error ? e.message : String(e) }, CONFIG_RETRY_INTERVAL_SEC, 0);
      });
    }, ms);
  }

  private async cycle(gen: number): Promise<void> {
    const config = await this.deps.getConfig();
    if (gen !== this.generation) return;
    if ("kind" in config) {
      this.finish(gen, config, CONFIG_RETRY_INTERVAL_SEC, 0);
      return;
    }
    const recorded = await this.deps.record(config.clipLengthSec);
    if (gen !== this.generation) return;
    if (isSilent(recorded.channels)) {
      // Not worth a recognition request (and providers reject it): wait for the next clip.
      this.deps.status("the captured audio is silent (player muted, ad break or loading?): not sending it");
      this.failures = 0;
      this.schedule(gen, nextCaptureDelayMs({ kind: "ok", outcome: "no-match" }, { intervalSec: config.captureIntervalSec, clipLengthSec: config.clipLengthSec, now: this.deps.now(), failures: 0 }));
      return;
    }
    const pcm = await this.deps.convert(recorded.channels, recorded.sampleRate, config);
    if (gen !== this.generation) return;
    const verdict = await this.deps.upload({
      pcm,
      sampleRate: config.sampleRate,
      channels: config.channels,
      capturedAt: Math.round(recorded.startedAt),
    });
    this.finish(gen, verdict, config.captureIntervalSec, config.clipLengthSec);
  }

  private finish(gen: number, verdict: ClipVerdict, intervalSec: number, clipLengthSec: number): void {
    if (gen !== this.generation) return;
    if (verdict.kind === "fatal") {
      this.stop();
      this.deps.stopped(verdict.detail);
      return;
    }
    this.failures = verdict.kind === "retry" ? this.failures + 1 : 0;
    this.deps.status(statusText(verdict));
    this.schedule(gen, nextCaptureDelayMs(verdict, { intervalSec, clipLengthSec, now: this.deps.now(), failures: this.failures }));
  }
}
