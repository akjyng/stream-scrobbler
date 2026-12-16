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
const VIDEO_CHECK_MS = 2000;
/** How long an allowed AudioContext may take to start. */
const AUDIO_START_MS = 500;

let context: AudioContext | undefined;
const sources = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>();
let tap: { video: HTMLVideoElement; processor: ScriptProcessorNode; source: MediaElementAudioSourceNode; sink: GainNode } | undefined;
/** Aborted on stop, so that a start still waiting for the player gives up. */
let current = new AbortController();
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

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function reportStatus(text: string): void {
  report({ target: "background", type: "status", text });
}

/** The player's video once it plays. The page may still be loading. */
async function waitForVideo(signal: AbortSignal): Promise<HTMLVideoElement | undefined> {
  for (;;) {
    const video = findVideo();
    if (signal.aborted) return undefined;
    if (video && !video.paused) return video;
    reportStatus("waiting for the stream to play");
    await sleep(VIDEO_CHECK_MS);
  }
}

/**
 * Resolves once Firefox lets this page process audio, which can take a click on the page. The
 * player must not be connected before that: its sound would go to a context that isn't running.
 */
async function audioAllowed(ctx: AudioContext, signal: AbortSignal): Promise<void> {
  // Not awaited: while blocked, resume() stays pending instead of failing.
  const resume = () => void ctx.resume().catch(() => undefined);
  resume();
  await sleep(AUDIO_START_MS);
  if (ctx.state === "running" || signal.aborted) return;
  reportStatus("click anywhere on the page to allow audio capture");
  await new Promise<void>((resolve) => {
    const done = new AbortController();
    const finish = () => {
      done.abort();
      resolve();
    };
    for (const type of ["click", "keydown"]) document.addEventListener(type, resume, { capture: true, signal: done.signal });
    ctx.addEventListener("statechange", () => { if (ctx.state === "running") finish(); }, { signal: done.signal });
    signal.addEventListener("abort", finish, { signal: done.signal });
  });
}

/** Feed `video`'s sound to the recorder, as well as to the speakers. */
function connect(ctx: AudioContext, video: HTMLVideoElement): void {
  disconnect();
  let source = sources.get(video);
  if (!source) {
    source = ctx.createMediaElementSource(video);
    source.connect(ctx.destination); // keep the stream audible
    sources.set(video, source);
  }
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
  tap = { video, processor, source, sink };
}

async function start(channel: string | undefined, auto: boolean): Promise<void> {
  stop();
  const { signal } = current;
  const aborted = () => signal.aborted; // a call, because it changes while we wait
  const found = auto ? await waitForVideo(signal) : findVideo();
  if (aborted()) return;
  if (!found) {
    report({ target: "background", type: "stopped", reason: "no playing video found on this page" });
    return;
  }
  const ctx = (context ??= new AudioContext());
  if (ctx.state !== "running") await audioAllowed(ctx, signal);
  if (aborted()) return;
  connect(ctx, found.isConnected ? found : (findVideo() ?? found));

  loop = new CaptureLoop({
    getConfig: () => sendToBackground<ConfigReply>({ target: "background", type: "config", ...(auto && channel !== undefined && { channel }) }),
    record: (seconds) => {
      // Twitch sometimes replaces its video element, for example when changing channel.
      const video = tap?.video.isConnected === false ? findVideo() : undefined;
      if (video) connect(ctx, video);
      return recorder.record(seconds, ctx.sampleRate);
    },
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
      reportStatus(
        ctx.state === "suspended" ? "click anywhere on the page to allow audio capture" : tap?.video.muted === true ? `${text} (the player is muted: unmute it)` : text,
      );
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

function disconnect(): void {
  if (!tap) return;
  tap.source.disconnect(tap.processor);
  tap.processor.disconnect();
  tap.sink.disconnect();
  tap.processor.onaudioprocess = null;
  tap = undefined;
}

function stop(): void {
  current.abort();
  current = new AbortController();
  loop?.stop();
  loop = undefined;
  recorder.cancel("stopped");
  disconnect();
}

if (!globalThis.__livestreamScrobblerLoaded) {
  globalThis.__livestreamScrobblerLoaded = true;
  chrome.runtime.onMessage.addListener((raw: unknown) => {
    if ((raw as { target?: unknown } | undefined)?.target !== "content") return;
    const msg = raw as ToContent;
    if (msg.type === "stop") stop();
    else {
      start(msg.channel, msg.auto).catch((e: unknown) => {
        stop();
        report({ target: "background", type: "stopped", reason: `could not capture the player: ${e instanceof Error ? e.message : String(e)}` });
      });
    }
  });
}
