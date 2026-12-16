# Livestream Scrobbler — Specification

## 1. Overview

Livestream Scrobbler identifies the songs played on a livestream you are watching, keeps a
reviewable record of them, and scrobbles the ones you approve to Last.fm. It works like
web-scrobbler, but for livestreams, where the music is just audio in a video stream with no
track metadata.

Song recognition is done by **recognition providers**: plugins you choose and install
separately (§3). Twitch is the first supported site. The capture method works on any browser tab, so other
sites (e.g. YouTube live) can be added later mainly by adding site-specific metadata lookups.

### Goals
- Identify songs in a Twitch stream you are watching, using short audio clips from the tab.
- Record, for each confirmed song: artist, title, album (if known), track duration (if
  known), detection time (UTC), estimated track start time (UTC), stream elapsed time,
  channel, and a VOD link at the right timestamp when the channel has public VODs.
- A review list for editing, deleting and approving entries.
- Scrobble approved entries to Last.fm, following Last.fm's rules.

### Non-goals (this version)
- Monitoring streams you are not watching (no server-side stream capture).
- Building a fingerprint catalogue: recognition uses external services, through plugins.
- Installing providers from inside the app, or downloading provider code (see §13).
- Multi-user use or hosting; it is a single-user tool that runs on your own machine.
- "Now playing" updates to Last.fm.

## 2. Architecture

Two runtime parts, both TypeScript, plus recognition provider packages loaded by the local app:

```
 Chrome                                      Your machine (localhost only)
┌────────────────────────────────────┐      ┌──────────────────────────────────────────────┐
│ Extension (Manifest V3)            │      │ Local app (Node.js)                          │
│                                    │ HTTP │                                              │
│  toolbar click ─► service worker ──┼─────►│  /api/clips ─► Provider host ─► [provider]   │
│   (tabCapture stream id)           │      │                    │          (plugin pkg)   │
│        │                           │      │                    ▼                         │
│        ▼                           │      │          Confirmation & dedup                │
│  offscreen document                │      │                    │                         │
│   - plays tab audio back to you    │      │                    ▼                         │
│   - takes PCM clips in the format  │      │  SQLite ◄── Timing & VOD (Twitch Helix)      │
│     the active provider asks for   │      │     │                                        │
│                                    │      │     └──► Review UI + API ──► Last.fm         │
│  side panel ──── review UI ────────┼─────►│                                              │
└────────────────────────────────────┘      └──────────────────────────────────────────────┘
```

**Extension**: captures audio and nothing else. It holds no API secrets and knows nothing
about providers beyond the audio format to deliver.
- *Service worker*: after you click the toolbar button on a tab, it gets a tab-capture stream
  id (`chrome.tabCapture.getMediaStreamId`) and starts the offscreen document. It works out
  the channel from the tab URL (`twitch.tv/<channel>`).
- *Offscreen document*: opens the tab's audio stream and routes it back to the speakers,
  because capturing a tab otherwise mutes it for you. It asks the local app for the **capture
  parameters** (sample rate, channels, clip length, interval; derived from the active
  provider, §3.3). On each interval it takes a clip of raw audio, converts it to 16-bit PCM at
  the requested rate and channel count (Web Audio API, no encoder), and posts it to the local
  app.
- *Side panel*: shows the review UI served by the local app, plus capture status.

**Local app**: everything else. It runs from a terminal (`npm start`) or as a Windows desktop
app with a tray icon, which hosts the same code and shows the review UI in a window.
- HTTP API on `127.0.0.1` for the extension and the review UI.
- **Provider host**: loads the provider packages listed in the provider config, validates
  them, applies their declared limits, and passes clips to the active provider (§3).
- Confirmation/dedup engine (pure logic, §4).
- Metadata lookup for track duration (§3.6).
- Twitch Helix client for stream metadata and VODs.
- Last.fm client (web auth, signing, scrobbling).
- SQLite storage.
- Serves the review UI, also usable in a normal browser tab at `http://127.0.0.1:<port>/`.

### Packages
The repository is an npm workspace:

| Package | Role |
|---|---|
| `@stream-scrobbler/provider-api` | The stable provider contract: TypeScript types, the API version constant, and dependency-free validators for manifests and results (used by the host, the test kit and providers alike). No runtime dependencies. The only thing a provider needs to depend on. |
| `@stream-scrobbler/provider-testkit` | A conformance test suite and audio helpers for provider authors (dev dependency only). |
| `@stream-scrobbler/provider-fake` | A scriptable provider for tests and demos. It recognises nothing real. |
| `@stream-scrobbler/provider-audd` | The bundled, legitimate provider (AudD, §3.5). |
| root (`stream-scrobbler`) | The local app and the extension. Depends on `provider-api`, never on a specific provider. |

Third-party providers live in their own packages and repositories and are installed by the
user (§3.4).

### Stack
| Concern | Choice | Record |
|---|---|---|
| Language/runtime | TypeScript (strict), Node.js 22+ | 0001 |
| Architecture | Extension for capture, local app for the rest | 0007 |
| Recognition | Plugin providers behind a versioned interface | 0015 (replaces 0014) |
| Provider loading | npm packages listed in a config file, loaded at startup, in-process | 0016 |
| Bundled provider | AudD (AcoustID assessed and rejected) | 0017 |
| Metadata lookup | Internal, fixed chain; not pluggable | 0018 |
| Repository layout | npm workspaces | 0019 |
| Sampling & confirmation | Fixed interval; confirmation by agreeing start times | 0009 |
| Storage | SQLite via Node's built-in `node:sqlite` | 0010 |
| Local HTTP server & validation | Fastify; zod for every external payload | 0011 |
| Extension ↔ app security | Loopback binding, pairing token, CORS locked to the extension | 0012 |
| UI and extension build | Preact for the review UI; esbuild bundles | 0013 |

Records are in `docs/decisions/`.

## 3. Capture and recognition providers

### 3.1 Capture loop
1. You open a Twitch stream in Chrome and click the extension's toolbar button. That click is
   the user gesture tab capture requires.
2. The offscreen document fetches the capture parameters (§3.3) and takes a clip of
   `clipLengthSec` every `captureIntervalSec`, as 16-bit PCM in the provider's requested
   format.
3. Each clip is posted to the local app with: channel, tab URL, `capturedAt` (UTC ms, the
   wall-clock time the clip *started*), sample rate, channel count and length.
4. The provider host checks the provider's limits (§7), calls the active provider, records an
   **observation** from the result and runs the confirmation engine. Clips are not stored.
5. Capture stops when you click the button again, or close or navigate away from the tab.

In Firefox, which has no tab capture API, a content script taps the Twitch player's `<video>`
element with Web Audio instead, and the background script relays its requests to the app
(record 0021). Steps 2–5 are otherwise the same, and both browsers share the capture loop.

**Automatic listening (Firefox, off by default).** The extension can start by itself when a Twitch
channel opens, for every channel or only listed ones. Chrome can't: tab capture needs a click.
- One tab at a time: a tab being listened to is never dropped for another. When it closes, an open
  channel tab takes over, the one in front first.
- Stopping by hand, or a failure that needs the user, leaves the open channels alone until their
  tab goes to another channel or the settings change.
- It waits for the player, and for Firefox to allow audio, before connecting to the player:
  connecting earlier would mute the stream.
- It asks for the capture parameters with `?channel=`; the app adds `live` when it knows, and an
  offline channel isn't recorded.

Capture pauses while no provider is active, or while the provider is rate-limited, out of quota or
failing (§7).

### 3.2 The provider contract (`@stream-scrobbler/provider-api`)
A provider package's default export is a `RecognitionProvider`:

```ts
export const PROVIDER_API_VERSION = 1;

interface RecognitionProvider {
  manifest: ProviderManifest;
  create(ctx: ProviderContext): Promise<ProviderInstance>;
  // optional: find the cover of a song recognised earlier, without a recognition request
  findArtwork?(track: RecognisedTrack, opts: { fetch: typeof fetch; signal: AbortSignal }): Promise<string | undefined>;
}

interface ProviderManifest {
  id: string;                 // stable, e.g. "audd"; lowercase, [a-z0-9-]
  name: string;               // shown in the UI
  version: string;            // the package's semver
  apiVersion: number;         // PROVIDER_API_VERSION it was built against
  description: string;
  homepage?: string;
  official: boolean;          // false = uses an undocumented/unofficial service; UI shows a warning
  audio: {
    sampleRate: number;       // e.g. 16000, 44100
    channels: 1 | 2;
    clipLengthSec: { min: number; max: number; default: number };
  };
  limits: {
    minIntervalSec: number;   // never call more often than this
    maxPerHour?: number;
    maxPerDay?: number;
    billing: "free" | "quota" | "per-request";  // drives usage warnings in the UI
  };
  settings: SettingField[];   // what the user must/can configure (API keys etc.)
  capabilities: {
    songOffset: boolean;      // returns the position within the song
    duration: boolean;        // returns track duration
  };
}

type SettingField = {
  key: string; label: string; description?: string; required: boolean;
} & (
  | { type: "secret" }                                          // API keys; never shown back
  | { type: "string"; default?: string }
  | { type: "number"; default?: number; min?: number; max?: number }
  | { type: "boolean"; default?: boolean }
  | { type: "select"; options: { value: string; label: string }[]; default?: string }
);

interface ProviderContext {
  settings: Readonly<Record<string, string | number | boolean>>;  // validated against manifest.settings
  fetch: typeof fetch;        // provided by the host (timeouts, test injection)
  log: (level: "debug" | "info" | "warn" | "error", msg: string, data?: object) => void;
}

interface ProviderInstance {
  recognise(clip: AudioClip, opts: { signal: AbortSignal }): Promise<RecognitionResult>;
  dispose?(): Promise<void>;
}

interface AudioClip {
  pcm: Int16Array;            // interleaved 16-bit PCM in manifest.audio format
  sampleRate: number;
  channels: 1 | 2;
  capturedAt: number;         // UTC ms when the clip started
}

type RecognitionResult =
  | { kind: "match"; track: RecognisedTrack }
  | { kind: "no-match" }
  | { kind: "error"; reason: "rate-limited" | "quota" | "auth" | "unavailable" | "bad-input" | "transient";
      message: string; retryAfterSec?: number };

interface RecognisedTrack {
  artist: string; title: string; album?: string; releaseYear?: number;
  songOffsetSec?: number;     // position within the song where the clip occurred
  durationSec?: number;
  providerTrackId?: string;   // stable id within this provider (used for grouping)
  isrc?: string;
  artworkUrl?: string;        // album cover, if the service sends one
  links?: { label: string; url: string }[];
  notes?: string[];           // e.g. "plays faster than the original"
}
```

Rules of the contract:
- **Providers receive raw PCM** and do their own encoding or fingerprinting. The core makes no
  assumption about any provider's wire format.
- **"No match" is a result, not an error.** Providers map their service's "processed but
  nothing found" response to `no-match`.
- Providers return typed errors rather than throwing. If one throws anyway, the host treats it
  as `unavailable`. Each call has a host-enforced timeout (default 20 s) through `signal`.
- **Versioning.** `apiVersion` is an integer. Additive, optional changes keep the number;
  anything breaking increments it. The host lists the API versions it supports and refuses
  others with a clear message. `provider-api` follows semver aligned with that number.
- `provider-api` has no runtime dependencies, so depending on it costs a provider nothing. It
  exports `validateManifest` and `validateResult`, which the host applies to every provider and
  every result. A result that fails validation is treated as an `unavailable` error.

### 3.3 Capture parameters
The host combines the active provider's manifest with your settings:
- sample rate and channels come from `manifest.audio`;
- `clipLengthSec` is your setting, clamped to the manifest's `min`/`max`;
- `captureIntervalSec = max(your setting, manifest.limits.minIntervalSec)`.
The extension fetches them from `GET /api/capture-config` at start and whenever the active
provider or settings change.

### 3.4 Installing and loading providers
- Providers are ordinary npm packages. User-installed providers go in a **provider directory**
  inside the app's data folder (`data/providers/`, a plain npm project, git-ignored), so they
  never become dependencies of the core: `cd data/providers && npm install <package or path>`.
  Bundled providers (`provider-audd`, `provider-fake`) resolve from the core's own workspace.
- **Built-in providers** (`provider-audd`) are always loaded. `data/providers.json` lists any
  other packages to load, which provider is active, and optionally local provider folders that
  the review page may install:
  ```json
  {
    "providers": ["some-provider"],
    "active": "audd",
    "available": [{ "package": "some-provider", "source": "../some-provider", "name": "Some provider", "description": "…" }]
  }
  ```
  A fresh install lists nothing, with nothing active until a provider is configured. The fake
  provider is never loaded by default.
- **Installing from the page.** The Providers page lists `available` entries with an Install
  button (after a warning about trust). Installing runs
  `npm install --install-links --ignore-scripts` with the folder in the provider directory: a
  copy (later edits to the folder never reach the app without a reinstall), no install
  scripts, nothing downloaded for the provider itself. The package name in the folder must
  match the entry. The package is then added to `providers` and loaded without a restart.
  `source` must be a local path (absolute, `./` or `../`, relative to the data directory): only
  someone who can edit the file can make code installable, never the page itself.
- At startup the host imports each listed package (provider directory first, then the core's
  workspace). It validates the manifest (zod), checks `apiVersion` and checks that ids are
  unique. A provider that fails any check is shown in the UI with the reason and is otherwise
  ignored; one bad provider never stops the app.
- Editing the list by hand requires a restart; installing from the page doesn't (reinstalling
  a provider that's already loaded does, because Node caches loaded modules). Changing the
  active provider or its settings never does.
- **Trust.** A provider runs in-process with the same permissions as the app: it can read your
  settings and files and make network calls. Installing one means trusting it like any npm
  package. The app doesn't sandbox providers. The UI marks providers whose manifest says
  `official: false`.
- **No remote install.** The app never downloads provider code from the internet; it only
  installs local folders listed in `providers.json` (see §13).

### 3.5 Bundled provider: AudD
`@stream-scrobbler/provider-audd` uses AudD's standard recognition endpoint (one request per
clip). Assessment and choice are in record 0017. In short: AudD recognises short excerpts from
anywhere in a song and returns the position within the song; AcoustID, though free, only
identifies whole recordings from their start, so it can't serve this use.
- Manifest:
  - audio: 44.1 kHz mono, clip 5–12 s (default 10);
  - `minIntervalSec` 15, `billing: "per-request"`;
  - one required `secret` setting (API token);
  - capabilities: `songOffset` and `duration`.
- It encodes the PCM as WAV in memory and posts it with `return=apple_music,spotify` for
  duration. It maps responses as follows:
  - `status=success` with `result=null` → `no-match`;
  - `timecode` → `songOffsetSec`;
  - Spotify `duration_ms` / Apple Music `durationInMillis` → `durationSec`;
  - Apple Music `artwork`, else Spotify `album.images` → `artworkUrl`;
  - error codes → typed errors (auth / quota / bad-input / transient).
- `findArtwork` uses the picture of the song's lis.tn page, which costs no request, and skips the
  grey placeholder shown for songs without one.
- Cost: after AudD's free trial requests, every clip is billed. The UI shows usage against
  the daily cap.

### 3.6 Metadata lookup (not pluggable)
If the provider doesn't return a duration, the core looks it up through an internal
`MetadataSource` chain: the iTunes Search API (search by artist and title), then Last.fm
`track.getInfo`. Otherwise it's left unknown, and you can enter it in the review UI. Results
are cached. This chain is an internal interface and not a plugin point: see record 0018 for
why.

**Album covers** for the review page come from the first of these that has one:
1. the cover the provider sent with its match (`artworkUrl`);
2. the iTunes Search API;
3. Deezer's search API;
4. the provider's `findArtwork`, if it has one.

Steps 2–4 run in the background as soon as a song is recognised, one song every 4 seconds at most,
and are cached (misses for a week). Steps 2 and 3 need the title and main artist to match, and
prefer the play's album. Once you correct a play's artist, title or album, steps 1 and 4 are
skipped: if the match was wrong, so is its cover. Covers load only from a fixed list of servers (Apple, Deezer,
Spotify, AudD's song pages), which the page's security policy enforces. The user can turn covers
off, which also stops the lookups.

## 4. Confirmation and deduplication

A single match does not prove a song was heard: talking over the music causes both misses and
false positives. The engine is pure, deterministic logic.

**Implied start.** For a match observation,
`impliedStart = capturedAt − songOffsetSec`. Two clips of the same playback should give nearly
the same implied start; this is the same thing as "the song offset advanced by the real time
between the clips".

**Song key.** Normalised `artist + title`: case-folded, whitespace collapsed, and featured-artist
suffixes and bracketed tags stripped (e.g. `feat. X`, `(Remastered 2011)`), so that
cosmetic differences still group together. When the provider returns a `providerTrackId`, the key
is `<provider id>:<providerTrackId>` instead.

**Play.** A play is one playback of one song. A new match observation joins an existing play
when it has the same song key and `|impliedStart − play.estimatedStart| ≤ startToleranceSec`
(default 10 s). Otherwise, unless one of the cases below applies, it starts a new play. So:
- repeated detections of the same playback collapse into one entry (dedup);
- the same song played again later becomes a separate entry (its implied start differs).

**Pauses.** If the stream pauses a song, later matches imply a later start. A match of the same
song whose implied start is later by more than the tolerance still joins the play when the
shift is no longer than the time since the play's last match (so a pause can explain it) and
that time is within `playGapSec`. The shift is added to the play's `pausedMs`. The play keeps
its start time, later matches are compared after taking the pause out, and the expected end
moves back by the pause. Played time doesn't count the pause.

**Jumps.** Reloading the page or a change in the player's delay also moves the position, in either
direction. Two starts closer than 90% of the song's length (or `playGapSec` if the length is
unknown) can't be two playings, so the match joins the play, which keeps the **earliest** start:
- up to 60 s, the jump is recorded in `pausedMs`, so matches at either position fit;
- a larger jump joins only a confirmed play, and leaves its start and position alone, as the match
  was probably placed in the wrong part of the song.

A match that joins through a jump never confirms the play: that takes matches that agree. A song on
repeat starts at least its own length later, so it still becomes a new play.

A detected pause isn't always real: when a song repeats a section, the provider may place a
clip in either copy, so matches alternate between two implied starts. A match therefore joins
the play if it fits the position either before or after the pause. In that case the pause is
spurious, so the play's expected end is a little late and its played time a little low (the
safe direction for scrobbling).

**Providers without song offsets.** If the active provider doesn't report `songOffsetSec`
(`capabilities.songOffset = false`), the implied start can't be computed. In that case:
- observations of the same song key join the same play while the gap between them is at most
  `playGapSec`;
- `estimatedStart` falls back to the first match's `capturedAt`, and the entry is marked
  "start time approximate";
- confirmation still needs `minConfirmations` matches, but without the timing check.

**Confirmation.** A play is *confirmed* once it has at least `minConfirmations` (default 2)
agreeing match observations. Before that it is *unconfirmed*. Unconfirmed plays are kept,
shown under a separate filter in the review UI, and never scrobbled unless you approve one
by hand.

**Misses.** No-match observations and matches for other songs do not end a play: a streamer
talking for 20 s mid-song produces a gap, not two entries. A play is *closed* when either:
- a different song is confirmed with an implied start after this play's last observation, or
- nothing has matched it for `playGapSec` (default 90 s), or its known duration has elapsed
  since `estimatedStart`, whichever comes first.

A closed play stays **reopenable** for 15 minutes. A later match that belongs to it (same song
key, implied start within tolerance) reopens it rather than creating a duplicate entry. This
covers a play closed too early, typically because the reported duration was wrong. A play
reopened after a duration close stops using its duration for closing.

**Spacing clips out.** Until a song is confirmed, clips come every `captureIntervalSec`. After a
match of a confirmed play with a known length and position, the app's answer includes
`nextClipAt`, and the extension waits until then:
- if the song hasn't yet played long enough to scrobble (§6), when the next clip would show
  that it has;
- otherwise, 2 s after the song should end.

The wait is never shorter than `captureIntervalSec` and never longer than
`confirmedIntervalSec` (default 75 s) or `playGapSec` less the clip length. The cap limits how
late a new song is noticed when the current one is skipped. A miss returns to the normal interval.

**Estimates on a play.**
- `estimatedStart` is the median implied start of its observations. That is robust to one
  bad offset.
- `detectedAt` is the `capturedAt` of the first match observation.
- `heardFrom` / `heardUntil` run from the first matching clip's start to the last matching clip's end.
- `playedSec = min(heardUntil, estimatedStart + duration) − max(heardFrom, estimatedStart)`,
  a lower bound on how long you actually listened. It is used for Last.fm eligibility.
  With 30 s sampling it can undercount by up to one interval.

All thresholds (`minConfirmations`, `startToleranceSec`, `playGapSec`, `clipLengthSec`,
`captureIntervalSec`) are configurable in the settings page and stored in SQLite.

## 5. Stream timing and VODs (Twitch)

**Stream lookup.** On the first clip from a channel, and then every `streamRefreshSec`
(default 120 s), the local app calls Helix *Get Streams* (`user_login=<channel>`) and caches
the stream `id`, `user_id` and `started_at`.

**Latency.** You hear the stream later than it was broadcast. Wall-clock times (detection and
start time, which are what Last.fm cares about) are your listening times. Positions in the
stream and VOD subtract a `streamLatencySec` (default 5 s, adjustable) to convert back to
broadcast time.

**Stream elapsed time** = `estimatedStart − streamLatencySec − started_at`.

**VOD link.** Helix *Get Videos* (`user_id`, `type=archive`) is searched for the video whose
`stream_id` equals the live stream's `id`. The link is
`https://www.twitch.tv/videos/<video id>?t=<h>h<m>m<s>s`, with
`t = elapsed + vodOffsetSec + entry.vodOffsetAdjustSec`:
- `vodOffsetSec` is global (default −10 s), so the link lands just before the song starts;
- `vodOffsetAdjustSec` is per entry, editable in the review UI.

**Muted audio.** Twitch mutes copyrighted music in VODs. Get Videos has a `muted_segments`
field, but it is always `null` with an app access token, which is what this app uses
(record 0022). Separately, many streamers send music only to the live stream and keep it out of
the VOD (OBS's separate VOD audio track), which no API reports. So every VOD link carries a
note that the music may be silent there; a silent target is never treated as an error.

**Edge cases**
- *Channel offline* (Get Streams returns nothing): matches are still recorded with channel and
  times. Elapsed time and VOD link are left empty, and the capture status shows "channel
  appears offline".
- *VODs disabled or not public* (no matching archive): no link; the entry shows "no VOD
  available". The archive normally exists while the stream is still live (checked against
  the real API), but the lookup is retried a limited number of times, because the archive can appear
  after the stream starts.
- *Stream ends mid-session*, or a *new stream* starts (the stream `id` changes): entries keep
  the stream `id` that was live when they were detected. A later stream never re-links them.
- *VOD deleted later*: links aren't re-checked automatically; a "recheck VOD" action does it.

## 6. Last.fm

### Authentication (web auth flow)
1. From the settings page, "Connect Last.fm" opens
   `https://www.last.fm/api/auth/?api_key=<key>&cb=http://127.0.0.1:<port>/lastfm/callback?state=<state>`.
   The state is random, single-use and valid for 10 minutes: the callback is a plain browser
   redirect (no pairing token), so only a sign-in the app started can complete.
2. Last.fm redirects back with `token`. The app calls `auth.getSession` (signed) and stores the
   **session key** in SQLite. The session key doesn't expire unless you revoke it.
3. A revoked key (error 9) marks the connection as disconnected and prompts you to reconnect.

### Signing
Every authenticated call carries `api_sig = md5(concat(sorted(name+value for each param,
excluding format and callback)) + shared_secret)`, UTF-8. Pure function, tested against known
vectors.

### Eligibility (enforced before any scrobble; pure functions)
- Track duration must be **> 30 s**.
- The track must have played for **≥ min(duration / 2, 240 s)**, judged by `playedSec` (§4).
- If duration is unknown, the track is eligible only if `playedSec ≥ 240 s`. Otherwise you
  have to enter a duration in the review UI first.
- The scrobble **timestamp is the track's estimated start time** in UTC Unix seconds, never the
  detection time.
- Timestamps older than Last.fm accepts (14 days; community-reported, not in the docs we could
  read) or in the future are shown as ineligible, with the reason, before you try.

The UI shows why an ineligible entry is ineligible. Approving it is allowed; scrobbling it
is not.

### Scrobbling
- "Scrobble approved" sends approved, eligible, not-yet-scrobbled entries via `track.scrobble`,
  in batches of up to 50, with `artist`, `track`, `timestamp`, `album` and `duration` when
  known.
- The per-track response is checked (results are matched to the request by position):
  accepted → *scrobbled*; ignored (with Last.fm's ignored code and message) → *rejected*,
  reason shown, except code 5 (daily limit), which keeps the entry *approved* with a note and
  waits an hour. A *rejected* entry can be moved back to review.
- Errors: invalid session or token (4, 9, 14, 15, 17) → disconnect and prompt to reconnect;
  operation failed, offline, temporarily unavailable (8, 11, 16), rate limit (29), HTTP 5xx or
  network errors → keep entries approved and back off 1, 2, 4 … 60 minutes; invalid API key,
  signature or suspended key (10, 13, 26) → stop and point at the keys; anything else refuses the
  request: a batch is retried one entry at a time, and the entry that still fails is marked
  *failed* with the message.
- An entry is never sent twice. It leaves *approved* as soon as Last.fm answers for it. If the
  answer can't be read, or the app stops while a batch is in flight (recorded before sending),
  the entry is marked *failed* with a note to check the Last.fm profile, never re-sent
  automatically. Only one scrobble pass runs at a time.
- **Automatic scrobbling** (`autoScrobble`, off by default) sends approved plays without the button.
  Approval stays manual. A play is sent once it is closed and has been approved and unchanged for
  a minute, which leaves time to undo or edit. It follows the same rules and back-off as the
  button; after an error that waiting can't fix, it pauses for an hour or until reconnecting.
- Requests are signed POSTs to `https://ws.audioscrobbler.com/2.0/` with `format=json`.

## 7. Errors, limits and back-off

- **Back-off.** Every external call made by the core uses exponential back-off with jitter
  (base 1 s, cap 60 s, max 5 attempts) on network errors, HTTP 5xx, 429 and "temporarily
  unavailable" errors. The back-off logic is pure and tested with fake timers.
- **Provider limits (enforced by the host, not trusted to the provider).**
  - Never call more often than `minIntervalSec`.
  - Stop at `maxPerHour`/`maxPerDay`, or at your own daily cap for that provider if lower.
    The daily cap is a core setting kept per provider, so every provider gets one without
    declaring it. Providers with `billing: "per-request"` get a default daily cap of 100
    until you set your own (record 0020); others have none by default. Hourly and daily
    windows are rolling (last 60 minutes, last 24 hours).
  - The capture interval is never shorter than the clip length (no overlapping clips).
  - A clip arriving early is dropped, not queued.
  - Clips are never retried: a stale clip is worth little, and the next one is coming.
- **Provider errors.**
  - `rate-limited` → pause for `retryAfterSec`, or a growing back-off up to 10 minutes;
  - `quota` → pause until the next day or until settings change;
  - `auth` → pause, and the settings page flags the provider's secret;
  - `unavailable` (including a provider that threw) → growing back-off. After repeated
    failures the side panel shows "recognition unavailable" with the provider's message;
  - `transient` → no pause;
  - `bad-input` → logged; the next clip continues.
  The side panel always says why capture is paused.
- **Usage.** The host counts calls per provider, per day and in total, and shows them. For
  `billing` `quota`/`per-request` providers, the UI shows usage against the daily cap.
- **Limit notice.** From 80% of an hourly or daily limit, the page and the extension's menu say how
  much is used. Once it is used up, the page says that songs aren't being recognised and when
  requests free up, and how to raise the cap if it is the user's own. This counts the app's
  requests only, not what is left of the provider's plan.
- **Twitch.** Uses an app access token (client-credentials). It refreshes the token on 401 and
  respects the `Ratelimit-Remaining` / `Ratelimit-Reset` headers.
- **Last.fm.** Stays well under its published per-key rate; batches scrobbles.
- **iTunes Search.** Low volume (one lookup per new track, cached); backs off on 403/429.

## 8. Review UI

One page, served by the local app and shown both in the extension side panel and in a browser
tab:
- **List** of plays, newest first, filterable by status: *unconfirmed*, *pending review*,
  *approved*, *scrobbled*, *failed*, *deleted*, *all*. *Unconfirmed* and *pending review* hold
  only plays still awaiting review; approving an unconfirmed play (the reviewer vouches for
  it) moves it to *approved*.
- **Search** over the shown artist, title, album and channel: every word must appear, ignoring case
  and accents. It runs in the database, so it also finds plays beyond the 500 listed.
- **Grouped** by broadcast, in order of each group's newest play. Plays without a known stream are
  grouped by channel and local day. Can be turned off.
- Each row: artist, title, album, duration, estimated start (local time, with UTC on hover),
  stream elapsed time, channel, VOD link (with the muted note), confirmations count,
  eligibility status and reason.
- **Actions:** edit (artist, title, album, duration, start time, VOD offset), delete, approve,
  un-approve, "scrobble approved".
  - Edits are stored apart from what was detected, so later matches never overwrite them.
    The list shows the edited values (and marks them); the detected values stay available
    and each edit can be undone. Eligibility, stream elapsed time and the VOD link use the
    edited start time and duration.
  - "Approve all" approves the listed plays that are confirmed, eligible and not possible duplicates;
    the server checks each again. It can be undone for plays not scrobbled yet.
  - A play is marked as a possible duplicate when another play with the same normalised artist and
    title (edits included) starts within 15 minutes. Deleted, rejected and unconfirmed plays don't
    count as the other one. It is only a hint: both can still be approved one by one.
  - Delete is soft: the play moves to *deleted* and can be restored.
- **Settings:** thresholds and intervals (§4, §5, §7), Last.fm and Twitch keys, Last.fm
  connect/disconnect.
- **Providers:**
  - lists every provider in `providers.json` with name, version, API version, official or
    unofficial, load status (or the reason it failed), capabilities, and usage today/total;
  - a selector for the active provider;
  - a **settings form generated from the provider's `settings` declarations**: the field
    type, label, description, required flag, defaults, min/max and options all come from the
    manifest. The form validates against them before saving;
  - secrets show as "set" or "not set" and can only be replaced, never read back;
  - a "test" button that sends one short silent clip, to check the provider is reachable and
    configured (one request, labelled as such).
- **Backup and export** (record 0030):
  - a JSON backup of all plays, deleted ones included, with edits, review state, stream and VOD.
    It never contains keys, sessions, tokens or settings;
  - restoring checks the whole file first, then adds plays whose id isn't there yet. Existing plays
    are left alone, approved ones return to review, and open ones are closed;
  - a CSV of all plays as shown, without deleted ones. Cells that a spreadsheet would run as a
    formula are prefixed with an apostrophe.
- **New versions:** once a day the app asks GitHub for the latest release, and the page and the tray
  menu say if it is newer. Pre-releases are ignored, a version can be skipped, and the check can be
  turned off. The app never downloads or installs anything, and the link is fixed, not taken from
  the answer.
- Live updates while capture runs (polling the local API is enough).

## 9. Security and privacy

- Core secrets (Twitch client id/secret, Last.fm API key/secret) are entered on the settings page
  and stored in the SQLite file, or given as environment variables (`.env`), which take
  precedence. The app checks them with the service before saving and refuses ones it rejects.
  The API only says where each pair comes from, never the keys. The extension has none.
  Changing the Last.fm API key disconnects the account, as a session belongs to its key.
- Provider settings, secrets included, are entered in the settings page and stored in the
  SQLite file. Alternatively, they can be given as environment variables
  `SCROBBLER_PROVIDER_<ID>_<KEY>`, which take precedence. Stored secrets are never returned by
  the API. The Last.fm session key is stored in the SQLite file,
  which is git-ignored.
- The local app binds to `127.0.0.1` only, and answers only requests addressed to
  `127.0.0.1`, `localhost` or `[::1]` (a defence against DNS rebinding, where a website points
  its own host name at 127.0.0.1).
- The review page is served with the pairing token embedded, under a content security policy
  that allows only the app's own scripts and connections; it may be framed only by the app
  and the extension's side panel, which in turn frames only a loopback address.
- Any website could send requests to a localhost port, so state-changing endpoints require a
  **pairing token**. The app generates it on first run and you paste it into the extension
  once. CORS allows only the extension's origin and the app's own pages.
- Clips are handed to the active provider and then discarded; the core never writes audio to
  disk. What leaves the machine depends on the provider: audio for AudD, possibly only a
  fingerprint for others. Each provider's README must say which.
- Providers are trusted code (§3.4). Only install providers you trust.

## 10. Configuration

`.env` (port, and optionally the core secrets, §9); `data/providers.json` (which providers to load, §3.4); and
settings in SQLite (editable in the UI, including per-provider settings):

| Setting | Default |
|---|---|
| `captureIntervalSec` | 30 |
| `confirmedIntervalSec` | 75 |
| `clipLengthSec` | 10 |
| `minConfirmations` | 2 |
| `startToleranceSec` | 10 |
| `playGapSec` | 90 |
| `streamRefreshSec` | 120 |
| `streamLatencySec` | 5 |
| `vodOffsetSec` | −10 |
| `groupByStream` | on |
| `checkForUpdates` | on |

## 11. Testing

- **Unit tests (TDD) for all pure logic:** implied start and start-time estimation,
  play grouping, confirmation and dedup, play closing, `playedSec`, Last.fm eligibility, api_sig
  signing, stream elapsed time, VOD offset and URL formatting,
  back-off schedules.
- **Provider system first, against the fake provider:**
  - loading from config;
  - manifest validation and API-version refusal;
  - isolation of a failing provider;
  - limit enforcement (interval, hourly/daily caps);
  - each error kind's pause behaviour and timeouts;
  - capture-parameter derivation;
  - settings validation driven by the manifest;
  - secret masking.
- **Provider conformance suite** (`provider-testkit`): every provider package runs it, with its
  HTTP mocked. It checks:
  - the manifest is valid;
  - silence gives `no-match` or a typed error, never a throw;
  - it honours `signal`;
  - its results match the schema.
- **External APIs mocked** (AudD, iTunes Search, Twitch, Last.fm) using recorded/realistic
  payloads, including no-match responses, changed/unparseable responses, error responses,
  offline channel, no VOD and rate-limit responses.
- **Local API tests** with Fastify's request injection against an in-memory SQLite.
- **Review UI tests** in a real browser (Playwright).
- **Opt-in live checks** (`npm run test:live`) against the real APIs, using few requests.
- Extension: capture logic is kept thin; message handling and clip scheduling are unit-tested.
  Real capture is checked by hand in Chrome.

## 12. Open questions (to settle against real data)

1. Does AudD's `timecode` refer to the start of the clip or to the matched fragment, and how
   precise is it? This sets `startToleranceSec`.
2. Is 44.1 kHz mono the best clip format for AudD, or does 16 kHz work as well (smaller)?
3. Typical Twitch viewer latency, to calibrate `streamLatencySec` and `vodOffsetSec` against
   real VOD links.
4. ~~Twitch `muted_segments` offsets~~: not available with an app access token (record 0022).
5. Last.fm's exact limit on old scrobble timestamps.

## 13. Future: installing providers from the internet

Installing local folders listed in `providers.json` is supported (§3.4). Not in this version:
letting the settings page find, download and install provider packages from a registry, or
load provider code from a URL. Risks to solve first:
- **Arbitrary code execution.** A provider runs with the app's full permissions (files,
  network, stored secrets including the Last.fm session), so a malicious or compromised package
  gets all of it.
- **Supply-chain attacks.** Typosquatted names, hijacked maintainer accounts, and malicious
  updates to a package that was trustworthy when first installed.
- **Install-time scripts** run code before anything is loaded.
- **Silent updates** change trusted code without review.
Mitigations that would be needed: an allow-list or signed index of providers; pinned versions
with integrity hashes; installs with scripts disabled; an explicit review/consent step per
install and update; and running providers out-of-process (a worker or child process with
Node's permission model, or a separate service) so they can't reach the core's secrets.
