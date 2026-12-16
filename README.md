# Livestream Scrobbler

Identifies songs played on a Twitch livestream, stores confirmed matches locally, lets
you review/edit/approve them, and scrobbles approved tracks to Last.fm.

A browser extension captures short audio clips from the stream tab and sends them to a
local app on your machine. The app passes each clip to a pluggable recognition provider,
groups repeated detections into one play per song, and keeps everything in a local
SQLite database.

> Status: early development. Listening in Firefox, recognition with AudD, the review page and
> Last.fm scrobbling have been used on real streams. Chrome capture is built but has not been
> tried on a live stream yet.

## Install
Download these from the [latest release](https://github.com/akjyng/stream-scrobbler/releases/latest):

1. **The app (Windows):** unzip `livestream-scrobbler-windows-….zip` and run **Livestream
   Scrobbler.exe** ([more](#desktop-app-windows)). On Linux or macOS, run it from source, as below.
2. **The extension:**
   - **Firefox:** open the `.xpi` file in Firefox and confirm. It updates itself.
   - **Chrome:** unzip `livestream-scrobbler-chrome-….zip`, open `chrome://extensions`, turn on
     **Developer mode**, click **Load unpacked** and choose the folder. To update, replace the
     folder's contents and click reload.
3. **Connect them:** right-click the app's tray icon, choose *Copy pairing token*, and paste it into
   the extension's settings (**⚙**).
4. **Choose a provider** in the app under **Providers**.
5. **Add your Last.fm key** (and, optionally, Twitch keys) in the app under **Settings**.

The rest of this page covers running from source, and how everything works.

## Requirements
- Node.js 22.13+ (developed on 26; uses the built-in `node:sqlite`) and npm
- [gitleaks](https://github.com/gitleaks/gitleaks) (used by the pre-commit secret scan)

## Setup
```bash
git clone <this repo> && cd stream-scrobbler
git config core.hooksPath .githooks     # enable the gitleaks pre-commit hook
npm install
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

## Recognition providers
A provider identifies the song in each clip. **AudD** is built in: add its API token on the
review page's **Providers** tab and choose **Use this provider**.

Other providers are separate packages. To make one installable from the Providers tab, build it
in a local folder and list that folder in `data/providers.json`:
```json
{
  "providers": [],
  "active": "audd",
  "available": [{ "package": "provider-package-name", "source": "/path/to/the/provider", "name": "Provider name" }]
}
```
Restart the app; the provider appears under **Available to install**. Installing copies the
folder (install scripts don't run) and loads it at once. A provider runs with the app's own
access, including your stored keys, so only install providers you trust. To suggest or
contribute a provider, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Desktop app (Windows)
The same app with a tray icon instead of a terminal. Build it on Linux, macOS or WSL (needs
`zip`):

```bash
npm run package:desktop      # writes dist/desktop/livestream-scrobbler-windows-<version>.zip
```

Unzip it on Windows and run **Livestream Scrobbler.exe**. Nothing else needs installing. The
app isn't code-signed, so Windows SmartScreen may warn the first time.

- **Closing the window** keeps it running in the tray (under the **^** hidden icons).
- **Left-click** the icon to open the window. **Right-click** it for *Songs to review*, *Queued
  for Last.fm* (approved songs, ready to send), *Copy pairing token*, *Settings*,
  *Start with Windows*, *Restart* and *Quit*.
- **Data** lives in `%APPDATA%\Livestream Scrobbler\data`, separate from the `data/` folder
  that `npm start` uses. Run only one of the two at a time: they share a port.
- **Provider folders** are copied rather than installed with npm, so a provider that depends on
  other packages can't be installed. In `providers.json`, give `source` relative to the data
  folder, for example `../local-providers/my-provider`.

## Reviewing plays
Open **http://127.0.0.1:8790/** in a browser (the address the app prints on start), or
the extension's side panel (below). `npm start` builds the page first; if you start the
app another way, run `npm run build:ui` once.

- **Plays** lists plays by state. *To review* holds confirmed plays waiting for you;
  *Unconfirmed* holds songs heard only once so far (possibly false matches).
  - **Search** looks through artist, title, album and channel. Songs are grouped by broadcast, or
    by channel and day without Twitch keys.
  - **Approve** marks a play for scrobbling; **Unapprove** puts it back.
  - **Approve all** approves every song in *To review* that is confirmed and can be scrobbled,
    except possible duplicates. **undo** takes it back.
  - **Possible duplicate** marks a song that is listed twice within 15 minutes. Delete one, or
    approve both if it really played twice.
  - **Edit** corrects artist, title, album, length, start time (your local time) or the
    VOD link offset for that play. Edited values are underlined; the edit form shows what
    was detected and can undo all edits.
  - **Delete** hides a play; restore it from *Deleted*.
  - Each play says whether Last.fm will accept it and why (over 30 s long; heard for half
    its length or 4 minutes).
  - The VOD link opens the broadcast at the song. Twitch may mute the music there, or the
    streamer may keep music out of VODs: the link still lands at the right time.
- **Providers** activates a provider, tests it (one request), edits its settings, and
  installs providers listed as available.
  Secrets are never shown again once saved; leave the field blank to keep the stored one.
- **Settings** changes capture, confirmation and timing settings. Under *Display* you can turn
  off grouping by stream, album covers, the Twitch channel, the "music may be silent" note and the "can scrobble" text
  (songs that won't scrobble still say why). The desktop app can also be set to start with Windows.

**Backup and export**, under **Settings**: *Download backup* saves all songs, with edits and review
state, to a file that *Restore a backup* reads again. Restoring adds missing songs and never changes
the ones you have. Songs that were approved come back under *To review*, as they may have been
scrobbled since. The backup has no keys, sign-ins or settings. *Export CSV* is for spreadsheets.

The app asks GitHub once a day whether there is a newer version, and says so on the page and in the
tray menu. It installs nothing by itself. Turn it off under **Settings → Updates**.

Album covers come from the recognition provider when it sends one. Otherwise the app searches
Apple's iTunes and then Deezer, which receive the song's artist and title, and last asks the
provider. Images load from those services' servers. Turn covers off to stop all of it.

Once a song is confirmed, clips are taken less often (at most 75 s apart instead of 30), which
saves recognition requests. Change it with *Interval once confirmed* under **Settings**.

The page warns you from 80% of the daily request limit, and says when recognition continues once it's
used up. AudD is limited to 100 requests in 24 hours unless you set another cap under **Settings**. The
app can't see how many requests your AudD plan has left.

The page refreshes every few seconds while it's open.

## The browser extension
```bash
npm run build:extension      # builds extension/dist/chrome and extension/dist/firefox
npm run package:firefox      # also zips the Firefox build for signing (needs `zip`)
```
Clicking the toolbar button opens a small menu: the app's status and active provider, the
current channel, **Start/Stop listening**, the latest result, and shortcuts to the review page
and the side panel. The **⚙** button opens the extension's settings: enter the app address
(default `http://127.0.0.1:8790`) and the pairing token from the app's startup log, then
click **Save and test**.

**Firefox (140 or later)**
1. Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…** and pick
   `extension/dist/firefox/manifest.json`. A temporary add-on stays loaded until Firefox
   closes.
2. Open a Twitch channel, start the stream with sound on, click the toolbar button and
   **Start listening**. Firefox asks for access to Twitch and the local app the first time:
   allow it, then click **Start listening** again.
3. Keep the Twitch player unmuted: the Firefox version records the player's own audio, so a
   muted player gives silent clips. If the badge title says "click anywhere on the page",
   click the page once so Firefox allows audio processing.

**Automatic listening (Firefox only).** In the extension's settings (**⚙**), tick *Start listening
when a Twitch channel opens*, and optionally list the channels to do it for. It listens to one tab
at a time and follows it to other channels. Stopping from the menu leaves the open channels alone
until you go to another one. Firefox may need one click on the page before it allows audio
processing. With Twitch set up, offline channels aren't recorded. It uses your provider's requests
like normal listening, so the daily limit still applies.

**Chrome (116 or later)**
1. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose
   `extension/dist/chrome`.
2. Open a Twitch channel, click the toolbar button and **Start listening**.

Either way, the badge shows **ON** while it listens; the menu (or hovering over the button)
shows the latest result, and **Stop listening** stops it. Capture also stops when you close the tab, leave the channel
or reload the page. Clips go only to the local app, which decides which recognition provider
(if any) gets them.

**Review next to the stream:** the extension shows the review page in a side panel. In
Firefox open it from **View → Sidebar → Livestream Scrobbler** (or the sidebar button); in
Chrome open the side panel (the panel icon in the toolbar) and pick Livestream Scrobbler. The
menu's **Show reviews beside the stream** opens it in either browser.

Optional: set `SCROBBLER_EXTENSION_ID` in `.env` so the app accepts only your installation:
the id from `chrome://extensions`, or in Firefox the **Internal UUID** shown in
`about:debugging` (it changes each time a temporary add-on is loaded).

## Twitch stream times and VOD links
Add Twitch keys under **Settings → Twitch** (create an application at
https://dev.twitch.tv/console/apps, client type *Confidential*). Each play then records the
Twitch stream it was heard on, how far into the broadcast the song started, and a link to
that moment in the channel's VOD (when the channel keeps VODs). The music is often silent in
VODs: Twitch mutes copyrighted songs, and many streamers keep music out of their VODs entirely
(a separate VOD audio track in OBS). The link still lands at the right moment of the broadcast.

Untick **Show stream time and VOD link** in the same place to hide both; they are still recorded.

The link aims 10 seconds before the song (`vodOffsetSec`, after subtracting
`streamLatencySec`, 5 s by default). Change either under **Settings**, or shift one play's
link with **Edit → VOD link offset**. If a VOD wasn't found yet or was deleted, **recheck**
next to the link looks again.

## Scrobbling to Last.fm
1. Create an API account at https://www.last.fm/api/account/create (any application name;
   the callback URL can be left empty). Enter the **API key** and **Shared secret** under
   **Settings → Last.fm**. The app checks them with Last.fm before saving.
2. Still there, click **Connect Last.fm**, and approve access on the Last.fm page
   that opens. You come back to a page saying "Connected as …". The session is stored in
   `data/scrobbler.db` and lasts until you disconnect or revoke it on Last.fm.
3. Approve plays, then **Approved → Scrobble approved**. Or turn on **Settings → Scrobble approved
   songs automatically**: each song is then sent about a minute after you approve it, once it has
   finished playing. Until then you can still unapprove or edit it.

What gets sent: each approved play that Last.fm will accept: longer than 30 s, heard for half
its length or 4 minutes (whichever is less), and started within the last 14 days. The
timestamp is the song's estimated **start**, not when it was detected; your edits (artist,
title, album, length, start) are what's sent. Plays that aren't eligible stay approved, with
the reason shown.

After sending, a play is *Scrobbled*, or *Rejected* with Last.fm's reason (for example a
filtered artist). If Last.fm's daily limit is hit, plays stay approved and you can try again
later. A play is never sent twice: if Last.fm's answer can't be read, or the app stopped while
sending, the play is marked *Failed* with a note to check your Last.fm profile before approving
it again.

## API keys in a file instead
Keys can also be set as environment variables or in a `.env` file (copy `.env.example`): in the
project folder for `npm start`, or in the data folder for the desktop app. The names are
`LASTFM_API_KEY`, `LASTFM_SHARED_SECRET`, `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET`. Keys in
the file win over keys saved in the app, and changes need a restart.

## Development commands
```bash
npm test             # unit tests (Vitest); external APIs are mocked
npm run test:live    # opt-in live checks against real APIs (needs credentials in .env)
npm run test:browser # opt-in review page tests in headless Chromium
                     #   (first run: npx playwright install chromium)
npm run build:ui     # build the review page into dist/ui
npm run typecheck    # tsc --noEmit, strict mode
npm run lint         # ESLint with type-aware typescript-eslint rules
npm run check        # typecheck + lint + unit tests (run before committing)
npm run build        # compile src/ to dist/
```

## Project docs
- `SPEC.md` — product specification (features, architecture, domain rules)
- `docs/decisions/` — design decisions and their rationale
- `CONTRIBUTING.md` — development workflow, and how to write or suggest a provider

## Licence
MIT — see [LICENSE](LICENSE). Installable providers are separate packages with their own
licences.
