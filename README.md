# Livestream Scrobbler

Identifies songs played on a Twitch livestream, stores confirmed matches locally, lets
you review/edit/approve them, and scrobbles approved tracks to Last.fm.

A browser extension captures short audio clips from the stream tab and sends them to a
local app on your machine. The app passes each clip to a pluggable recognition provider,
groups repeated detections into one play per song, and keeps everything in a local
SQLite database.

> Status: early development. The local app (storage, recognition pipeline, HTTP API), the
> bundled AudD provider and a minimal capture extension exist; the review UI, Twitch VOD
> links and Last.fm scrobbling are not built yet.

## Requirements
- Node.js 22.13+ (developed on 26; uses the built-in `node:sqlite`) and npm
- [gitleaks](https://github.com/gitleaks/gitleaks) (used by the pre-commit secret scan)

## Setup
```bash
git clone <this repo> && cd stream-scrobbler
git config core.hooksPath .githooks     # enable the gitleaks pre-commit hook
npm install
cp .env.example .env                    # then fill in your API credentials
```

## Running the local app
```bash
npm start
```
The app listens on `http://127.0.0.1:8790` (change with `SCROBBLER_PORT`) and keeps its
data in `./data` (`SCROBBLER_DATA_DIR`):

- `data/scrobbler.db` — plays, observations, settings
- `data/providers.json` — which provider packages to load and which one is active
- `data/providers/` — where extra provider packages are installed with npm

On start it prints a **pairing token**; the extension needs it to talk to the app. The
token stays the same across restarts. Every API call except `GET /api/health` needs it in
the `x-scrobbler-token` header.

Providers listed in `providers.json` that can't be loaded are reported in the log (with
the install command when one is missing) and don't stop the app.

## The browser extension
```bash
npm run build:extension      # bundles into extension/dist
```
1. In Chrome, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**
   and choose the `extension/dist` folder.
2. The options page opens when you first click the toolbar button: enter the app address
   (default `http://127.0.0.1:8790`) and the pairing token from the app's startup log, then
   **Save and test**.
3. Open a Twitch channel page and click the toolbar button. The badge shows **ON** while it
   listens; hover over the button to see the latest result. Click again to stop. It also
   stops when you close the tab or leave the channel.

Capturing a tab mutes it in Chrome, so the extension plays the audio back to you. Clips are
sent only to the local app; the app decides which recognition provider (if any) gets them.

Optional: set `SCROBBLER_EXTENSION_ID` in `.env` to the id shown on `chrome://extensions`, so
the app accepts requests from that extension only.

## Development commands
```bash
npm test             # unit tests (Vitest); external APIs are mocked
npm run test:live    # opt-in live checks against real APIs (needs credentials in .env)
npm run typecheck    # tsc --noEmit, strict mode
npm run lint         # ESLint with type-aware typescript-eslint rules
npm run check        # typecheck + lint + unit tests (run before committing)
npm run build        # compile src/ to dist/
```

## Project docs
- `SPEC.md` — product specification (features, architecture, domain rules)
- `docs/decisions/` — design decisions and their rationale
