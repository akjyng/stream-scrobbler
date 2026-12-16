/* global window, document, AudioContext */
// Runs in the test page before the player script: see player-capture.browser.test.ts.
let listener;
let clicked = false;
document.addEventListener("click", () => { clicked = true; }, { capture: true });

const Real = AudioContext;
window.AudioContext = class extends Real {
  constructor() {
    super();
    if (!clicked) void super.suspend();
  }
  resume() {
    return clicked ? super.resume() : new Promise(() => undefined);
  }
};
const create = Real.prototype.createMediaElementSource;
Real.prototype.createMediaElementSource = function (element) {
  window.h.connected += 1;
  return create.call(this, element);
};

window.h = {
  messages: [],
  connected: 0,
  tell: (message) => listener({ target: "content", ...message }),
  addPlayer: () => {
    const video = document.createElement("video");
    video.style.cssText = "width:300px;height:200px";
    video.muted = true;
    video.src = "/tone.wav";
    document.body.append(video);
    void video.play();
    document.addEventListener("click", () => { video.muted = false; });
  },
  removePlayer: () => document.querySelector("video").remove(),
};
window.chrome = {
  runtime: {
    onMessage: { addListener: (fn) => { listener = fn; } },
    sendMessage: (message) => {
      const { pcm, ...rest } = message;
      window.h.messages.push({ ...rest, ...(pcm && { peak: pcm.reduce((a, b) => Math.max(a, Math.abs(b)), 0) }) });
      return Promise.resolve(
        message.type === "config" ? { sampleRate: 16000, channels: 1, clipLengthSec: 1, captureIntervalSec: 1 } : { kind: "ok", outcome: "no-match" },
      );
    },
  },
};
