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
npm run build:extension      # builds extension/dist/chrome and extension/dist/firefox
```
The first time you click the toolbar button, the options page opens. Enter the app address
(default `http://127.0.0.1:8790`) and the pairing token from the app's startup log, then
click **Save and test**.

**Firefox (128 or later)**
1. Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…** and pick
   `extension/dist/firefox/manifest.json`. A temporary add-on stays loaded until Firefox
   closes.
2. Open a Twitch channel, start the stream with sound on, and click the toolbar button.
   Firefox asks for access to Twitch and the local app the first time: allow it, then click
   the button again.
3. Keep the Twitch player unmuted: the Firefox version records the player's own audio, so a
   muted player gives silent clips. If the badge title says "click anywhere on the page",
   click the page once so Firefox allows audio processing.

**Chrome (116 or later)**
1. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose
   `extension/dist/chrome`.
2. Open a Twitch channel and click the toolbar button.

Either way, the badge shows **ON** while it listens; hover over the button for the latest
result, and click again to stop. Capture also stops when you close the tab, leave the channel
or reload the page. Clips go only to the local app, which decides which recognition provider
(if any) gets them.

Optional: set `SCROBBLER_EXTENSION_ID` in `.env` so the app accepts only your installation:
the id from `chrome://extensions`, or in Firefox the **Internal UUID** shown in
`about:debugging` (it changes each time a temporary add-on is loaded).

## Twitch stream times and VOD links
With `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET` in `.env` (create an application at
https://dev.twitch.tv/console/apps, client type *Confidential*), each play records the
Twitch stream it was heard on, how far into the broadcast the song started, and a link to
that moment in the channel's VOD (when the channel keeps VODs). The music is often silent in
VODs: Twitch mutes copyrighted songs, and many streamers keep music out of their VODs entirely
(a separate VOD audio track in OBS). The link still lands at the right moment of the broadcast.

The link aims 10 seconds before the song (`vodOffsetSec`, after subtracting
`streamLatencySec`, 5 s by default). Change either with `PUT /api/settings`, or shift one play's
link with `PATCH /api/plays/<id>` and `{"vodOffsetAdjustSec": 15}`. If a VOD wasn't found
yet or was deleted, `POST /api/plays/<id>/vod/recheck` looks again.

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
