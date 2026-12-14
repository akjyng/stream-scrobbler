/**
 * Offscreen document: holds the tab's audio stream, keeps it audible, and every capture interval
 * records one clip, converts it to the provider's format and posts it to the local app.
 */
import { floatToInt16, interleave, takeFrames } from "./lib/pcm.js";
import { buildClipRequest, interpretClipResponse, nextCaptureDelayMs, type ClipVerdict } from "./lib/upload.js";
import type { FromOffscreen, ToOffscreen } from "./messages.js";

interface CaptureConfig {
  sampleRate: number;
  channels: 1 | 2;
  clipLengthSec: number;
  captureIntervalSec: number;
}

interface Running {
  readonly stream: MediaStream;
  readonly context: AudioContext;
  readonly appUrl: string;
  readonly token: string;
  readonly channel: string | undefined;
  timer: ReturnType<typeof setTimeout> | undefined;
  failures: number;
  /** While recording: collected chunks and when the first one started. */
  recording: { chunks: Float32Array[][]; frames: number; startedAt: number | undefined; need: number; done: () => void } | undefined;
}

let running: Running | undefined;

function report(msg: FromOffscreen): void {
  void chrome.runtime.sendMessage(msg).catch(() => undefined);
}

async function start(m: Extract<ToOffscreen, { type: "start" }>): Promise<void> {
  stop();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: m.streamId } } as unknown as MediaTrackConstraints,
    video: false,
  });
  const context = new AudioContext();
  const source = context.createMediaStreamSource(stream);
  source.connect(context.destination); // capturing mutes the tab; play it back so you still hear it
  await context.audioWorklet.addModule("capture-worklet.js");
  const node = new AudioWorkletNode(context, "capture-processor");
  source.connect(node);

  const r: Running = { stream, context, appUrl: m.appUrl, token: m.token, channel: m.channel, timer: undefined, failures: 0, recording: undefined };
  running = r;

  node.port.onmessage = (event: MessageEvent<Float32Array[]>) => {
    const rec = r.recording;
    if (!rec) return;
    const frames = event.data[0]?.length ?? 0;
    // Wall-clock start of this batch: it just ended, so subtract its duration.
    rec.startedAt ??= Date.now() - (frames / context.sampleRate) * 1000;
    rec.chunks.push(event.data);
    rec.frames += frames;
    if (rec.frames >= rec.need) rec.done();
  };
  for (const track of stream.getAudioTracks()) {
    track.addEventListener("ended", () => {
      stop();
      report({ target: "background", type: "stopped", reason: "the tab's audio ended" });
    });
  }
  schedule(r, 0);
}

function stop(): void {
  const r = running;
  running = undefined;
  if (!r) return;
  clearTimeout(r.timer);
  for (const t of r.stream.getTracks()) t.stop();
  void r.context.close();
}

function schedule(r: Running, delayMs: number): void {
  r.timer = setTimeout(() => {
    void cycle(r);
  }, delayMs);
}

async function fetchConfig(r: Running): Promise<CaptureConfig | ClipVerdict> {
  try {
    const res = await fetch(new URL("/api/capture-config", r.appUrl), { headers: { "x-scrobbler-token": r.token } });
    if (res.status === 409) return { kind: "wait", until: undefined, detail: "no recognition provider is active in the app" };
    if (res.status === 401 || res.status === 403) return { kind: "fatal", detail: "the app refused the pairing token: check the extension options" };
    if (!res.ok) return { kind: "retry", detail: `capture config: HTTP ${String(res.status)}` };
    return (await res.json()) as CaptureConfig;
  } catch {
    return { kind: "retry", detail: "can't reach the app: is it running?" };
  }
}

function record(r: Running, seconds: number): Promise<{ channels: Float32Array[]; startedAt: number }> {
  return new Promise((resolve) => {
    const rec = {
      chunks: [] as Float32Array[][],
      frames: 0,
      startedAt: undefined as number | undefined,
      need: Math.ceil(seconds * r.context.sampleRate),
      done: () => {
        r.recording = undefined;
        resolve({ channels: takeFrames(rec.chunks, rec.need), startedAt: rec.startedAt ?? Date.now() });
      },
    };
    r.recording = rec;
  });
}

/** Resample and mix down/up with the browser's own resampler. */
async function convert(channels: Float32Array[], fromRate: number, config: CaptureConfig): Promise<Int16Array> {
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

async function cycle(r: Running): Promise<void> {
  if (running !== r) return;
  const config = await fetchConfig(r);
  if ("kind" in config) {
    finish(r, config, 30, 0);
    return;
  }
  const { channels, startedAt } = await record(r, config.clipLengthSec);
  if (running !== r) return;
  const pcm = await convert(channels, r.context.sampleRate, config);
  const req = buildClipRequest({
    appUrl: r.appUrl,
    token: r.token,
    clip: { pcm, sampleRate: config.sampleRate, channels: config.channels, capturedAt: Math.round(startedAt) },
    ...(r.channel !== undefined && { channel: r.channel }),
  });
  let verdict: ClipVerdict;
  try {
    const res = await fetch(req.url, req.init);
    verdict = interpretClipResponse(res.status, await res.json().catch(() => undefined));
  } catch {
    verdict = { kind: "retry", detail: "can't reach the app: is it running?" };
  }
  finish(r, verdict, config.captureIntervalSec, config.clipLengthSec);
}

function finish(r: Running, verdict: ClipVerdict, intervalSec: number, clipLengthSec: number): void {
  if (running !== r) return;
  if (verdict.kind === "fatal") {
    stop();
    report({ target: "background", type: "stopped", reason: verdict.detail });
    return;
  }
  r.failures = verdict.kind === "retry" ? r.failures + 1 : 0;
  const text =
    verdict.kind === "ok"
      ? verdict.outcome === "match"
        ? `heard ${verdict.label ?? "a match"}`
        : verdict.outcome === "no-match"
          ? "listening (no match in the last clip)"
          : `provider error: ${verdict.label ?? "unknown"}`
      : verdict.kind === "wait"
        ? `waiting: ${verdict.detail}`
        : `retrying: ${verdict.detail}`;
  report({ target: "background", type: "status", text });
  schedule(r, nextCaptureDelayMs(verdict, { intervalSec, clipLengthSec, now: Date.now(), failures: r.failures }));
}

chrome.runtime.onMessage.addListener((raw: unknown) => {
  if ((raw as { target?: unknown } | undefined)?.target !== "offscreen") return;
  const msg = raw as ToOffscreen;
  if (msg.type === "stop") stop();
  else {
    start(msg).catch((e: unknown) => {
      stop();
      report({ target: "background", type: "stopped", reason: `could not capture the tab: ${e instanceof Error ? e.message : String(e)}` });
    });
  }
});
