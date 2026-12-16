---
name: lastfm-scrobble-rules
description: Last.fm scrobbling rules and API behaviour as implemented and verified in this project — eligibility (30 s / half or 4 min), start-time timestamps, web auth with a one-time state, api_sig signing, track.scrobble batching and responses, error codes, and the at-most-once rule. Use this whenever touching anything Last.fm here (src/core/lastfm.ts, src/core/eligibility.ts, src/app/lastfm/*), changing when a play counts as scrobblable, debugging a scrobble that was ignored, rejected, failed or landed at the wrong time, or adding a Last.fm API call — even if the task only mentions "scrobbling" or "the profile".
---

# Last.fm scrobbling: rules and verified behaviour

Last.fm's documentation site (last.fm/api/*) refuses automated fetching (HTTP 402), so don't
plan on reading it from an agent. What's here was checked against a secondary source (pylast's
source, web search) and then against the real API; each item says which.

## Eligibility (src/core/eligibility.ts, src/core/lastfm.ts)
- Track longer than **30 s**; heard for **≥ min(ceil(duration/2), 240 s)** (`playedSec`, which
  excludes pauses). Unknown duration → eligible only once heard **≥ 240 s**.
- Start within the last **14 days** and not in the future (2 min slack). The 14 days is
  community-reported, not seen in official docs; Last.fm reports a breach as ignored code 3.
- Ineligible plays may be approved but are not sent; the reason string is shown in the UI, so
  keep reasons human-readable ("heard 99 s of 200 s; needs 100 s (half the track)").

## The timestamp is the start time
`timestamp[i]` = estimated **start** of the track, UTC Unix **seconds** (floor of ms/1000),
never detection time. Start comes from the play engine (median of capturedAt − song offset),
overridden by the reviewer's edit. Verified live: two plays scrobbled ~2 h later appeared at
their estimated starts.

## Web auth (src/app/lastfm/service.ts)
1. `https://www.last.fm/api/auth/?api_key=KEY&cb=<callback>`; we put a random single-use
   `state` (10 min) in the callback query: `http://127.0.0.1:PORT/lastfm/callback?state=…`.
   Last.fm appends `&token=…` (verified live).
2. `auth.getSession` (signed) with `token` → `{ session: { name, key } }`. The session key
   doesn't expire; store it (kv `lastfm.session`). The callback route has no pairing token
   (it's a browser redirect), so the state is what authenticates it.

## Requests and signing (src/app/lastfm/client.ts)
- Every call: **POST** `https://ws.audioscrobbler.com/2.0/`, form-encoded, `format=json`.
- `api_sig` = md5 hex of all params (incl. `method`, `api_key`, `sk`) **sorted by name**,
  concatenated `name+value` with no separators, then the shared secret, UTF-8. **`format` and
  `callback` are excluded.** The exclusion was a guess (pylast never sends `format`); the live
  `auth.getToken` / `auth.getSession` / `track.scrobble` calls succeeding confirms it.
- Test vectors in tests/unit/core/lastfm.test.ts were computed with Python's hashlib; compute
  new ones the same way rather than with the code under test.
- `checkCredentials()` (signed `auth.getToken`) is a side-effect-free way to prove key, secret
  and signing; `npm run test:live` uses it.

## track.scrobble
- Up to **50** per call: `artist[i]`, `track[i]`, `timestamp[i]`, optional `album[i]`,
  `duration[i]` (whole seconds), `sk`.
- Response: `{ scrobbles: { "@attr": {accepted, ignored}, scrobble: X } }` where X is an
  **object for one track, an array for several**. Each has `ignoredMessage: { code, "#text" }`
  (code may be a string). Results are matched to the request **by position**; if the count or
  shape doesn't fit, the outcome is "unknown".
- Ignored codes: 0 ok, 1 artist filtered, 2 track filtered, 3 timestamp too old, 4 too far in
  the future, 5 daily limit (retry later; keep the play approved, wait 1 h).

## Errors → what to do
| Code | Meaning | Handling |
|---|---|---|
| 4, 9, 14, 15, 17 | auth/session/token invalid | drop session, prompt to reconnect |
| 8, 11, 16 | operation failed / offline / temporarily unavailable | back off 1→60 min, keep approved |
| 29 | rate limit | same back-off |
| 10, 13, 26 | bad API key / signature / suspended key | stop; fix `.env` |
| other (e.g. 6 invalid params) | request refused | retry batch one by one; failing one → *failed* |
HTTP 5xx, network errors and non-JSON bodies are transient. Error bodies are JSON
`{ error: <number>, message }`.

## At most once (docs/decisions/0024)
A duplicate scrobble is worse than a missing one. A play leaves *approved* as soon as Last.fm
answers for it; "unknown" outcomes become *failed* with a "check your profile" note; the ids
in flight are stored in kv `lastfm.sending` before the request and any left over at startup
are marked *failed*. Only one pass runs at a time. Don't add automatic resending of
doubtful plays without a dedup check (e.g. user.getRecentTracks).

## Config
`LASTFM_API_KEY` and `LASTFM_SHARED_SECRET` (alias `LASTFM_API_SECRET`) in `.env`; values
starting with `your-` count as unset. Creating the API account and approving access in the
browser are human steps.

## Automatic scrobbling
`autoScrobble` (off by default) calls `LastfmService.autoScrobble()` every 15 s. It sends only plays that
are approved, eligible, closed, and unchanged for a minute (the undo window). Errors that waiting
cannot fix pause it for an hour or until reconnecting. The button waits for an automatic pass and then
sends the rest, so nothing is sent twice.
