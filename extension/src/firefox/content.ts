/**
 * Firefox content script, injected into the Twitch tab on start. Taps the player's <video>
 * element with Web Audio and runs the shared capture loop; uploads go through the background
 * script.
 *
 * Once an element is routed through Web Audio it is only audible through our AudioContext, so
 * the context and the source → speakers connection are kept for the page's lifetime; stopping
 * only disconnects the tap.
 */
/* eslint-disable @typescript-eslint/no-deprecated -- ScriptProcessorNode on purpose, see start() */
import { convertClip } from "../audio.js";
import { CaptureLoop } from "../lib/capture-loop.js";
import { ChunkRecorder } from "../lib/recorder.js";
import type { ClipVerdict } from "../lib/upload.js";
import type { ConfigReply, FromContent, ToContent } from "./messages.js";

declare global {
  var __livestreamScrobblerLoaded: boolean | undefined;
}

const BUFFER_FRAMES = 4096;

let context: AudioContext | undefined;
const sources = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>();
let tap: { processor: ScriptProcessorNode; source: MediaElementAudioSourceNode; sink: GainNode } | undefined;
let loop: CaptureLoop | undefined;
const recorder = new ChunkRecorder();

function sendToBackground<T>(msg: FromContent): Promise<T> {
  return chrome.runtime.sendMessage<FromContent, T>(msg);
}

function report(msg: FromContent): void {
  void chrome.runtime.sendMessage(msg).catch(() => undefined);
}

/** The Twitch player's video: the largest one that has started playing. */
function findVideo(): HTMLVideoElement | undefined {
  const videos = Array.from(document.querySelectorAll("video"));
  const area = (v: HTMLVideoElement) => v.clientWidth * v.clientHeight;
  return videos.filter((v) => v.readyState > 0).sort((a, b) => area(b) - area(a))[0];
}

async function start(channel: string | undefined): Promise<void> {
  stop();
  const video = findVideo();
  if (!video) {
    report({ target: "background", type: "stopped", reason: "no playing video found on this page" });
    return;
  }
  context ??= new AudioContext();
  let source = sources.get(video);
  if (!source) {
    source = context.createMediaElementSource(video);
    source.connect(context.destination); // keep the stream audible
    sources.set(video, source);
  }
  if (context.state === "suspended") await context.resume().catch(() => undefined);
  const ctx = context;

  // ScriptProcessorNode is deprecated but simple here; an AudioWorklet module would have to be
  // loaded from an extension URL into the page, which page CSP can block.
  const processor = ctx.createScriptProcessor(BUFFER_FRAMES, 2, 2);
  processor.onaudioprocess = (event) => {
    const input = event.inputBuffer;
    const channels = Array.from({ length: input.numberOfChannels }, (_, i) => input.getChannelData(i).slice());
    recorder.push(channels, input.sampleRate);
  };
  const sink = ctx.createGain();
  sink.gain.value = 0; // the processor must reach the destination to run; keep it silent
  source.connect(processor);
  processor.connect(sink);
  sink.connect(ctx.destination);
  tap = { processor, source, sink };

  loop = new CaptureLoop({
    getConfig: () => sendToBackground<ConfigReply>({ target: "background", type: "config" }),
    record: (seconds) => recorder.record(seconds, ctx.sampleRate),
    convert: convertClip,
    upload: (clip) =>
      sendToBackground<ClipVerdict>({
        target: "background",
        type: "upload",
        pcm: clip.pcm,
        sampleRate: clip.sampleRate,
        channels: clip.channels,
        capturedAt: clip.capturedAt,
        ...(channel !== undefined && { channel }),
      }),
    status: (text) => {
      report({
        target: "background",
        type: "status",
        text: ctx.state === "suspended" ? "click anywhere on the page to allow audio capture" : video.muted ? `${text} (the player is muted: unmute it)` : text,
      });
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
  loop.start();
}

function stop(): void {
  loop?.stop();
  loop = undefined;
  recorder.cancel("stopped");
  if (tap) {
    tap.source.disconnect(tap.processor);
    tap.processor.disconnect();
    tap.sink.disconnect();
    tap.processor.onaudioprocess = null;
    tap = undefined;
  }
}

if (!globalThis.__livestreamScrobblerLoaded) {
  globalThis.__livestreamScrobblerLoaded = true;
  chrome.runtime.onMessage.addListener((raw: unknown) => {
    if ((raw as { target?: unknown } | undefined)?.target !== "content") return;
    const msg = raw as ToContent;
    if (msg.type === "stop") stop();
    else {
      start(msg.channel).catch((e: unknown) => {
        stop();
        report({ target: "background", type: "stopped", reason: `could not capture the player: ${e instanceof Error ? e.message : String(e)}` });
      });
    }
  });
}
