/**
 * Chrome offscreen document: holds the tab's captured audio stream, keeps it audible, and runs
 * the shared capture loop on it.
 */
import { convertClip } from "./audio.js";
import { CaptureLoop } from "./lib/capture-loop.js";
import { ChunkRecorder } from "./lib/recorder.js";
import { fetchCaptureConfig, uploadClip } from "./lib/upload.js";
import type { FromOffscreen, ToOffscreen } from "./messages.js";

interface Running {
  readonly stream: MediaStream;
  readonly context: AudioContext;
  readonly loop: CaptureLoop;
  readonly recorder: ChunkRecorder;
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

  const recorder = new ChunkRecorder();
  node.port.onmessage = (event: MessageEvent<Float32Array[]>) => {
    recorder.push(event.data, context.sampleRate);
  };
  const loop = new CaptureLoop({
    getConfig: () => fetchCaptureConfig(m.appUrl, m.token, fetch),
    record: (seconds) => recorder.record(seconds, context.sampleRate),
    convert: convertClip,
    upload: (clip) => uploadClip({ appUrl: m.appUrl, token: m.token, clip, ...(m.channel !== undefined && { channel: m.channel }) }, fetch),
    status: (text) => {
      report({ target: "background", type: "status", text });
    },
    stopped: (reason) => {
      stop();
      report({ target: "background", type: "stopped", reason });
    },
    now: Date.now,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => {
      clearTimeout(h as ReturnType<typeof setTimeout>);
    },
  });
  running = { stream, context, loop, recorder };
  for (const track of stream.getAudioTracks()) {
    track.addEventListener("ended", () => {
      stop();
      report({ target: "background", type: "stopped", reason: "the tab's audio ended" });
    });
  }
  loop.start();
}

function stop(): void {
  const r = running;
  running = undefined;
  if (!r) return;
  r.loop.stop();
  r.recorder.cancel("stopped");
  for (const t of r.stream.getTracks()) t.stop();
  void r.context.close();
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
