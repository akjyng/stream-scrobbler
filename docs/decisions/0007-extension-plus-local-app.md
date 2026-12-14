# 0007 — Browser extension for capture, local app for everything else

**Status:** Accepted

## Context
Songs have to be recognised from a livestream's audio. The audio can come from the stream
itself on a server, or from the browser tab you're watching it in.

## Options
1. **Server-side recognition service subscription** (e.g. AudD's stream monitoring,
   `twitch:<channel>`). Simple, but priced per stream per month, and it runs whether or
   not you're listening.
2. **Local app pulls the stream** (streamlink + ffmpeg) and sends clips to a recognition API.
   Doesn't need a browser open, but needs extra system tools.
3. **Extension only**: capture, storage, UI and API calls all in a Chrome extension.
4. **Extension captures, local app does the rest.**

## Decision
Option 4. A Manifest V3 extension captures tab audio (`chrome.tabCapture` stream id from the
service worker after a user gesture → offscreen document → 16 kHz PCM clips via the Web
Audio API) and posts clips to a local Node.js app. The app handles recognition, confirmation, SQLite storage,
Twitch Helix, Last.fm and the review UI.

## Rationale
- Capture is lightweight: no streamlink/ffmpeg and no encoder; a 10 s clip is about 320 kB
  and only goes to localhost.
- It only records what you are actually watching, which suits scrobbling.
- API secrets (Last.fm shared secret, Twitch client secret) stay out of the browser.
- Most logic sits in plain Node code that is easy to test.
- The same capture works for any site, so YouTube live is mostly a metadata problem.

## Consequences
- Requires Chrome and the stream open in a tab; capture stops when the tab closes.
- Two parts to install: the local app and an unpacked extension.
- Localhost endpoints need protecting from other websites (see 0012).
