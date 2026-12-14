# Livestream Scrobbler — Specification

## 1. Overview

Livestream Scrobbler identifies the songs played on a livestream you are watching, keeps a
reviewable record of them, and scrobbles the ones you approve to Last.fm. It works like
web-scrobbler, but for livestreams, where the music is just audio in a video stream with no
track metadata.

Twitch is the first supported site. The capture method works on any browser tab, so other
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
- Building a fingerprint catalogue: recognition uses an external service.
- Multi-user use or hosting; it is a single-user tool that runs on your own machine.
- "Now playing" updates to Last.fm.

## 2. Architecture

Two parts, both TypeScript:

```
 Chrome                                         Your machine (localhost only)
┌───────────────────────────────────────┐      ┌───────────────────────────────────────────┐
│ Extension (Manifest V3)               │      │ Local app (Node.js)                       │
│                                       │ HTTP │                                           │
│  toolbar click ─► service worker ─────┼─────►│  /api/clips ─► Recogniser (Shazam | ...)  │
│   (tabCapture stream id)              │      │                   │                       │
│        │                              │      │                   ▼                       │
│        ▼                              │      │            Confirmation & dedup           │
│  offscreen document                   │      │                   │                       │
│   - plays tab audio back to you       │      │                   ▼                       │
│   - records 16 kHz PCM clips          │      │  SQLite ◄── Timing & VOD (Twitch Helix)   │
│                                       │      │     │                                     │
│  side panel ──── review UI ───────────┼─────►│     └──► Review UI + API ──► Last.fm      │
└───────────────────────────────────────┘      └───────────────────────────────────────────┘
```

**Extension**: captures audio and nothing else. It holds no API secrets.
- *Service worker*: after you click the toolbar button on a tab, it gets a tab-capture stream
  id (`chrome.tabCapture.getMediaStreamId`) and starts the offscreen document. It works out
  the channel from the tab URL (`twitch.tv/<channel>`).
- *Offscreen document*: opens the tab's audio stream and routes it back to the speakers,
  because capturing a tab otherwise mutes it for you. Every `captureIntervalSec` it takes a
  clip of raw audio, downmixes and resamples it to 16 kHz mono 16-bit PCM (Web Audio API, no
  encoder needed), and posts it to the local app.
- *Side panel*: shows the review UI served by the local app, plus capture status (listening /
  paused / error, requests used).

**Local app**: everything else.
- HTTP API on `127.0.0.1` for the extension and the review UI.
- Recogniser interface with a Shazam implementation (see §3 and §12). AudD or ACRCloud can be
  added later behind the same interface.
- Confirmation/dedup engine (pure logic, §4).
- Twitch Helix client for stream metadata and VODs.
- Last.fm client (web auth, signing, scrobbling).
- SQLite storage.
- Serves the review UI, also usable in a normal browser tab at `http://127.0.0.1:<port>/`.

### Stack
| Concern | Choice | Record |
|---|---|---|
| Language/runtime | TypeScript (strict), Node.js 22+ | 0001 |
| Architecture | Extension for capture, local app for the rest | 0007 |
| Recognition | Shazam's unofficial recognition endpoint, signature computed locally, behind a provider interface | 0014 (replaces 0008) |
| Sampling & confirmation | Fixed interval; confirmation by agreeing start times | 0009 |
| Storage | SQLite via Node's built-in `node:sqlite` | 0010 |
| Local HTTP server & validation | Fastify; zod for every external payload | 0011 |
| Extension ↔ app security | Loopback binding, pairing token, CORS locked to the extension | 0012 |
| UI and extension build | Preact for the review UI; esbuild bundles | 0013 |

Records are in `docs/decisions/`.

## 3. Capture and recognition

### Capture loop
1. You open a Twitch stream in Chrome and click the extension's toolbar button. That click is
   the user gesture tab capture requires.
2. The offscreen document takes a clip of `clipLengthSec` (default 10 s) every
   `captureIntervalSec` (default 30 s), as 16 kHz mono 16-bit PCM.
3. Each clip is posted to the local app with: channel, tab URL, `capturedAt` (UTC ms, the
   wall-clock time the clip *started*) and the clip length.
4. The local app passes the clip to the recogniser, records an **observation** and runs the
   confirmation engine. Clips are not stored after recognition.
5. Capture stops when you click the button again, or close or navigate away from the tab. It
   pauses if the recogniser is rate-limited or failing (§7).

### Recognition (Shazam, unofficial)
Shazam has no public web API. Its apps compute an audio **signature** (spectral-peak
fingerprint) on the device and send only that signature to Shazam's servers. This app does the
same:
1. The local app computes a Shazam signature from the PCM clip, using an existing open-source
   implementation of the reverse-engineered algorithm (chosen in the implementation plan,
   after checking its licence and that it still works).
2. It posts the signature to Shazam's (undocumented) recognition endpoint, as the Shazam
   apps do.
3. The response is parsed defensively (zod). Nothing in it is guaranteed.

Outcomes:
- A response with no matches is a **no-match observation**, a normal outcome. It is not an
  error.
- On a match, the observation stores artist, title, album and release year when present,
  Shazam's track key, the match **offset** (the position *within the song* where the clip
  occurred; called `songOffset` below), and the track duration if known. If the match reports
  a time skew (the audio plays faster or slower than the original, e.g. a sped-up version),
  that is kept as a note for review.
- **Duration** isn't reliably in Shazam's response. It comes from the iTunes Search API (a
  lookup by the Apple Music id Shazam returns, or a search by artist and title), then from
  Last.fm `track.getInfo`. Otherwise it is left unknown, and you can enter it in the review UI.
- HTTP errors, rate-limiting and unparseable responses are handled per §7. They never create
  observations.

### Risk: unofficial API
The endpoint and signature format are reverse-engineered and may change or be blocked at any
time, and using them is probably outside Shazam's terms. This is accepted for a personal tool.
Mitigations:
- Recognition sits behind a `Recogniser` interface, so another provider can be swapped in.
- The client keeps request rates low.
- Failures surface clearly in the side panel ("recognition unavailable"), with no silent loss
  of data. Capture state and existing entries are unaffected.

## 4. Confirmation and deduplication

A single match does not prove a song was heard: talking over the music causes both misses and
false positives. The engine is pure, deterministic logic.

**Implied start.** For a match observation,
`impliedStart = capturedAt − songOffset`. Two clips of the same playback should give nearly
the same implied start; this is the same thing as "the song offset advanced by the real time
between the clips".

**Song key.** Normalised `artist + title`: case-folded, whitespace collapsed, and featured-artist
suffixes and bracketed tags stripped (e.g. `feat. X`, `(Remastered 2011)`), so that
cosmetic differences still group together. Shazam's track key is used as the key instead when
present.

**Play.** A play is one playback of one song. A new match observation joins an existing play
when it has the same song key and `|impliedStart − play.estimatedStart| ≤ startToleranceSec`
(default 10 s). Otherwise it starts a new play. So:
- repeated detections of the same playback collapse into one entry (dedup);
- the same song played again later becomes a separate entry (its implied start differs).

**Confirmation.** A play is *confirmed* once it has at least `minConfirmations` (default 2)
agreeing match observations. Before that it is *unconfirmed*. Unconfirmed plays are kept,
shown under a separate filter in the review UI, and never scrobbled unless you approve one
by hand.

**Misses.** No-match observations and matches for other songs do not end a play: a streamer
talking for 20 s mid-song produces a gap, not two entries. A play is *closed* when either:
- a different song is confirmed with an implied start after this play's last observation, or
- nothing has matched it for `playGapSec` (default 90 s), or its known duration has elapsed
  since `estimatedStart`, whichever comes first.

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

**Muted audio.** Get Videos returns `muted_segments` (`offset`, `duration`). If the link's
target falls in a muted segment, the UI shows the link anyway, with a note ("this part of the
VOD may be muted"). It is not treated as an error.

**Edge cases**
- *Channel offline* (Get Streams returns nothing): matches are still recorded with channel and
  times. Elapsed time and VOD link are left empty, and the capture status shows "channel
  appears offline".
- *VODs disabled or not public* (no matching archive): no link; the entry shows "no VOD
  available". The lookup is retried a limited number of times, because the archive can appear
  after the stream starts.
- *Stream ends mid-session*, or a *new stream* starts (the stream `id` changes): entries keep
  the stream `id` that was live when they were detected. A later stream never re-links them.
- *VOD deleted later*: links aren't re-checked automatically; a "recheck VOD" action does it.

## 6. Last.fm

### Authentication (web auth flow)
1. From the settings page, "Connect Last.fm" opens
   `https://www.last.fm/api/auth/?api_key=<key>&cb=http://127.0.0.1:<port>/lastfm/callback`.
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
- Timestamps older than Last.fm accepts (about 14 days, to be confirmed) are flagged in the UI
  before you try.

The UI shows why an ineligible entry is ineligible. Approving it is allowed; scrobbling it
is not.

### Scrobbling
- "Scrobble approved" sends approved, eligible, not-yet-scrobbled entries via `track.scrobble`,
  in batches of up to 50, with `artist`, `track`, `timestamp`, `album` and `duration` when
  known.
- The per-track response is checked: accepted → *scrobbled*; ignored (with Last.fm's ignored
  code and message) → *rejected*, reason shown.
- Errors: invalid session → reconnect prompt; service offline/temporarily unavailable or
  rate-limited → retry with back-off (§7); invalid parameters → mark the entry failed with the
  message.
- An entry is never sent twice once it is *scrobbled* (idempotent by entry id).

## 7. Errors and rate limits

- **Back-off.** Every external call uses exponential back-off with jitter (base 1 s, cap 60 s,
  max 5 attempts) on network errors, HTTP 5xx, 429 and the provider's "temporarily
  unavailable" errors. Back-off logic is pure and tested with fake timers.
- **Twitch.** Uses an app access token (client-credentials). It refreshes the token on 401 and
  respects the `Ratelimit-Remaining` / `Ratelimit-Reset` headers.
- **Last.fm.** Stays well under its published per-key rate; batches scrobbles.
- **Shazam.** At most one recognition request per clip, never more often than every
  `captureIntervalSec`, and never retried: a stale clip is worth little, and the next clip is
  coming anyway. On HTTP 429 or repeated failures, recognition pauses with growing back-off
  (up to 10 minutes) and the side panel says why. Clips that arrive while paused are dropped.
  Responses that no longer match the expected shape are logged (shape only, no audio) and
  shown as "recognition unavailable — the unofficial API may have changed".
- **Usage counter.** The app counts recognition requests (per day and in total) and shows the
  count in the side panel, so unusual volumes are visible. There is no paid quota to protect.

## 8. Review UI

One page, served by the local app and shown both in the extension side panel and in a browser
tab:
- **List** of plays, newest first, filterable by status: *unconfirmed*, *pending review*,
  *approved*, *scrobbled*, *rejected/failed*.
- Each row: artist, title, album, duration, estimated start (local time, with UTC on hover),
  stream elapsed time, channel, VOD link (with muted note if relevant), confirmations count,
  eligibility status and reason.
- **Actions:** edit (artist, title, album, duration, start time, VOD offset), delete, approve,
  un-approve, "scrobble approved".
- **Settings:** thresholds and intervals (§4, §5, §7), Last.fm connect/disconnect, request
  usage.
- Live updates while capture runs (polling the local API is enough).

## 9. Security and privacy

- Secrets (Twitch client id/secret, Last.fm API key/secret) live only in the local app's
  `.env`; the extension has none. Shazam recognition needs no key. The Last.fm session key is stored in the SQLite file,
  which is git-ignored.
- The local app binds to `127.0.0.1` only.
- Any website could send requests to a localhost port, so state-changing endpoints require a
  **pairing token**. The app generates it on first run and you paste it into the extension
  once. CORS allows only the extension's origin and the app's own pages.
- Audio never leaves your machine: only the fingerprint signature is sent to Shazam. Clips are
  discarded after the signature is computed and are never written to disk.

## 10. Configuration

`.env` (secrets and port), and settings in SQLite (editable in the UI):

| Setting | Default |
|---|---|
| `captureIntervalSec` | 30 |
| `clipLengthSec` | 10 |
| `minConfirmations` | 2 |
| `startToleranceSec` | 10 |
| `playGapSec` | 90 |
| `streamRefreshSec` | 120 |
| `streamLatencySec` | 5 |
| `vodOffsetSec` | −10 |

## 11. Testing

- **Unit tests (TDD) for all pure logic:** implied start and start-time estimation,
  play grouping, confirmation and dedup, play closing, `playedSec`, Last.fm eligibility, api_sig
  signing, stream elapsed time, VOD offset and URL formatting, muted-segment detection,
  back-off schedules.
- **External APIs mocked** (Shazam, iTunes Search, Twitch, Last.fm) using recorded/realistic
  payloads, including no-match responses, changed/unparseable responses, error responses,
  offline channel, no VOD and rate-limit responses.
- **Signature generation** tested against a fixture: a known PCM clip must produce the
  expected signature.
- **Local API tests** with Fastify's request injection against an in-memory SQLite.
- **Review UI tests** in a real browser (Playwright).
- **Opt-in live checks** (`npm run test:live`) against the real APIs, using few requests.
- Extension: capture logic is kept thin; message handling and clip scheduling are unit-tested.
  Real capture is checked by hand in Chrome.

## 12. Open questions (to settle against real data)

1. Which signature implementation to use (WebAssembly build of the Rust implementation vs. a
   pure TypeScript one): its licence, and whether it still gets matches from Shazam today.
2. What exactly Shazam's match `offset` refers to (start of the clip vs. the matched fragment),
   and how precise it is. This sets `startToleranceSec`.
3. How often Shazam rate-limits a client sending one request per 30 s, over a long session.
4. Typical Twitch viewer latency, to calibrate `streamLatencySec` and `vodOffsetSec` against
   real VOD links.
5. Twitch `muted_segments` offsets: seconds from VOD start? To be confirmed on a real muted
   VOD.
6. Last.fm's exact limit on old scrobble timestamps.
