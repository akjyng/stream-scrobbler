# 0021 — Firefox support: capture the player element

**Status:** Accepted

## Context
The Chrome build uses `chrome.tabCapture` and an offscreen document. Firefox has neither:
it has no extension API for capturing a tab's audio, and screen-sharing capture does not
include tab audio.

## Options
1. **Tap the page's `<video>` element** from a content script with
   `createMediaElementSource`, and play it back through the same audio graph.
2. `video.mozCaptureStream()`: also removes the element's audio from the speakers and needs
   the same playback path, and is a non-standard API.
3. No Firefox support.

## Decision
Option 1. The content script is injected only when you click the toolbar button. It records
through a `ScriptProcessorNode`, because an AudioWorklet module would have to be loaded from
an extension URL into a page whose CSP can block it. Requests to the local app go through the
background script, because the content script's own requests follow the page's CSP and CORS
rules. Clip timing, conversion, uploads and back-off use the same capture loop as Chrome.

## Consequences
- What gets captured is the player's own output, so muting the Twitch player gives silent
  clips (the UI says so); the browser tab's own mute button does not matter.
- Once an element is routed through Web Audio it can only be heard through that audio graph,
  so the graph stays connected until the page unloads; stopping only removes the recorder.
- If Twitch swaps the video element (for example for some ads), clips may be silent until
  capture is restarted.
- Firefox asks for host permissions (Twitch and the local app) on first use.
