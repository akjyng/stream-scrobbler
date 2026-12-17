# Livestream Scrobbler

Finds out which songs play on a Twitch stream, lets you review them, and scrobbles the ones you
approve to Last.fm.

A browser extension records short clips of the stream, and a small app on your own computer sends them
to a recognition service and keeps the list of songs. See
[what leaves your computer](docs/guide.md#what-leaves-your-computer).

- **Recognises songs while you watch**, with start times and album covers
- **Nothing is scrobbled without your approval**, one by one or all at once
- **Links each song to its moment in the VOD**
- **Can start listening by itself** when you open a channel (Firefox)

> Early version. It has been used on real streams with Firefox and Windows. The Chrome extension
> hasn't been tried on a live stream yet.

## Install
Download these from the [latest release](https://github.com/akjyng/stream-scrobbler/releases/latest):

1. **The app (Windows):** unzip `livestream-scrobbler-windows-….zip` and run **Livestream
   Scrobbler.exe**. Windows may warn you the first time, as the app isn't code-signed. On Linux or
   macOS, [run it from source](docs/guide.md#running-from-source).
2. **The extension:**
   - **Firefox (140 or later):** open the `.xpi` file in Firefox and confirm. It updates itself.
   - **Chrome (116 or later):** unzip `livestream-scrobbler-chrome-….zip`, open
     `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose the folder.

## Set up
1. **Connect the two:** right-click the app's tray icon and choose **Copy pairing token**. Click the
   extension's button, then **⚙**, paste the token and click **Save and test**.
2. **Choose how songs are recognised:** in the app, under **Providers**, add a token for
   [AudD](https://dashboard.audd.io) and click **Use this provider**. New accounts get 300
   free requests; more needs a paid plan. The app stops at 100 requests a day unless you change it.
3. **Connect Last.fm:** under **Settings**, add a free
   [Last.fm API key](https://www.last.fm/api/account/create), then click **Connect Last.fm**.
4. **Twitch (optional):** add Twitch keys under **Settings** to get stream times and VOD links.

## Use
1. Open a Twitch channel with the sound on, click the extension's button and choose **Start
   listening**.
2. Songs appear in the app under **To review**. Fix any mistakes with **Edit**, then **Approve** the
   ones you want.
3. Open **Approved** and click **Scrobble approved**, or let the app do it by itself: **Settings →
   Scrobble approved songs automatically**.

Closing the app's window keeps it running in the tray. To stop it, right-click the icon and choose
**Quit**.

## More
- **[Guide](docs/guide.md)**: every feature in detail, what leaves your computer, and running from source
- **[Troubleshooting](docs/guide.md#troubleshooting)**
- **[Contributing](CONTRIBUTING.md)**: development, and writing or suggesting a recognition provider
- **[Specification](SPEC.md)** and **[design decisions](docs/decisions/README.md)**

## Licence
MIT, see [LICENSE](LICENSE). Installable providers are separate packages with their own licences.
