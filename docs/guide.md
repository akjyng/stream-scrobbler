# Guide

The details behind the [README](../README.md). Start there to install.

- [Reviewing songs](#reviewing-songs)
- [Recognition and its cost](#recognition-and-its-cost)
- [Scrobbling to Last.fm](#scrobbling-to-lastfm)
- [Twitch stream times and VOD links](#twitch-stream-times-and-vod-links)
- [The browser extension](#the-browser-extension)
- [The Windows app](#the-windows-app)
- [What leaves your computer](#what-leaves-your-computer)
- [Adding other providers](#adding-other-providers)
- [Running from source](#running-from-source)
- [Troubleshooting](#troubleshooting)

## Reviewing songs
The review page is the app's window, http://127.0.0.1:8790 in a browser, or the extension's side
panel. It refreshes every few seconds.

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

## Recognition and its cost
Each clip is one request to your recognition provider. Until a song is confirmed by a second match,
a clip is taken every 30 seconds. After that they are at most 75 seconds apart, which saves requests.
Change either under **Settings**.

The page warns you from 80% of the daily request limit, and says when recognition continues once it's
used up. AudD is limited to 100 requests in 24 hours unless you set another cap under **Settings**. The
app can't see how many requests your AudD plan has left.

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

## The browser extension
The toolbar button opens a small menu: the app's status, the current channel, **Start/Stop
listening**, the latest result, and shortcuts to the review page and the side panel. The badge shows
**ON** while it listens. Listening stops when you close the tab, leave the channel or reload the page.

**Firefox** asks for access to Twitch and the local app the first time: allow it, then click **Start
listening** again. Keep the Twitch player unmuted, as Firefox records the player's own sound. If the
badge's tooltip says "click anywhere on the page", click the page once.

**Automatic listening (Firefox only).** In the extension's settings (**⚙**), tick *Start listening
when a Twitch channel opens*, and optionally list the channels to do it for. It listens to one tab
at a time and follows it to other channels. Stopping from the menu leaves the open channels alone
until you go to another one. Firefox may need one click on the page before it allows audio
processing. With Twitch set up, offline channels aren't recorded. It uses your provider's requests
like normal listening, so the daily limit still applies.

**Review next to the stream:** the extension shows the review page in a side panel. In
Firefox open it from **View → Sidebar → Livestream Scrobbler** (or the sidebar button); in
Chrome open the side panel (the panel icon in the toolbar) and pick Livestream Scrobbler. The
menu's **Show reviews beside the stream** opens it in either browser.

Optional: set `SCROBBLER_EXTENSION_ID` in `.env` so the app accepts only your installation:
the id from `chrome://extensions`, or in Firefox the **Internal UUID** shown in
`about:debugging` (it changes each time a temporary add-on is loaded).

## The Windows app
- **Closing the window** keeps it running in the tray (under the **^** hidden icons).
- **Left-click** the icon to open the window. **Right-click** it for *Songs to review*, *Queued
  for Last.fm* (approved songs, ready to send), *Copy pairing token*, *Settings*,
  *Start with Windows*, *Restart* and *Quit*.
- **Data** lives in `%APPDATA%\Livestream Scrobbler\data`, separate from the `data/` folder
  that `npm start` uses. Run only one of the two at a time: they share a port.
- **Provider folders** are copied rather than installed with npm, so a provider that depends on
  other packages can't be installed. In `providers.json`, give `source` relative to the data
  folder, for example `../local-providers/my-provider`.
- **Updating:** choose **Quit** in the tray menu, then unzip the new version over the old folder. Your
  songs and settings are kept elsewhere, so they stay.

## What leaves your computer
- **Audio clips** go from the extension to the app on your own computer, and from there only to the
  recognition provider you chose. They aren't saved to disk. AudD receives the audio.
- **Artist and title** of each song go to Apple's iTunes, to find its length and cover, and to Deezer
  if Apple has no cover. Cover images load from those services, Spotify or AudD. Turning covers
  off under **Settings** stops the cover searches and images.
- **Channel names** go to Twitch, if you added Twitch keys.
- **Approved songs** go to Last.fm when you scrobble them.
- **A daily check** asks GitHub for the newest version, unless you turn it off.

## Adding other providers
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
contribute a provider, see [CONTRIBUTING.md](../CONTRIBUTING.md).

## Running from source
You need Node.js 22.13 or later (developed on 26) and npm. For development, also
[gitleaks](https://github.com/gitleaks/gitleaks), which scans commits for secrets.

```bash
git clone https://github.com/akjyng/stream-scrobbler.git && cd stream-scrobbler
npm install
git config core.hooksPath .githooks     # only for development: turns on the secret scan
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

### Building the extension
```bash
npm run build:extension      # builds extension/dist/chrome and extension/dist/firefox
npm run package:firefox      # also zips the Firefox build for signing (needs `zip`)
```
- **Firefox:** open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…** and pick
  `extension/dist/firefox/manifest.json`. It stays loaded until Firefox closes.
- **Chrome:** open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and
  choose `extension/dist/chrome`.

### Building the Windows app
```bash
npm run package:desktop      # writes dist/desktop/livestream-scrobbler-windows-<version>.zip
```
It builds on Linux, macOS or WSL, and needs `zip`.

### API keys in a file
Keys can also be set as environment variables or in a `.env` file (copy `.env.example`): in the
project folder for `npm start`, or in the data folder for the desktop app. The names are
`LASTFM_API_KEY`, `LASTFM_SHARED_SECRET`, `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET`. Keys in
the file win over keys saved in the app, and changes need a restart.

### Commands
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

## Troubleshooting

| Problem | What to do |
|---|---|
| Windows warns before the app starts | The app isn't code-signed. Choose **More info → Run anyway** if you downloaded it from this repository. |
| "Another program is using this app's port" | The app is already running, in the tray or in a terminal. Quit that one first. |
| Updating the app fails with "permission denied" or "file in use" | Closing the window leaves it running. Right-click the tray icon and choose **Quit**, then copy the files. |
| The extension says the app isn't running | Start the app, and check the app address in the extension's settings (**⚙**). |
| The extension says the pairing token was rejected | Right-click the tray icon, choose **Copy pairing token**, and paste it into the extension's settings. From source, the token is in the startup log. |
| It listens, but finds nothing in Firefox | Unmute the Twitch player, and click once on the page. Firefox records the player's own sound. |
| Songs stopped being recognised | Look at the top of the review page: it says if the request limit is reached, or if the provider refused your token. |
| A song says "Won't scrobble" | Last.fm only accepts songs over 30 seconds long, heard for half their length or 4 minutes. |
| A song is *Failed* | The app couldn't tell whether Last.fm got it. Check your Last.fm profile before approving it again. |
| The VOD link has no music | Twitch mutes copyrighted songs, and many streamers leave music out of VODs. The position is still right. |
| The VOD link lands too early or late | Change *VOD link offset* under **Settings**, or use **Edit** for one song. |

On Windows, `app.log` in the data folder (tray menu: **Open data folder**) has more detail. Check it
for anything private before posting it in an issue.
