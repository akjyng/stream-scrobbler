---
name: twitch-helix
description: Twitch Helix API behaviour as used and verified in this project — app access tokens, Get Streams (started_at), finding a live stream's VOD via Get Videos stream_id, rate-limit headers, VOD timestamps and latency offsets, muted segments, and offline / no-VOD / stream-ended cases. Use this whenever working on src/app/twitch/*, src/core/stream-timing.ts, VOD links, stream elapsed time, or a VOD link that lands at the wrong moment or has no music — even if the task just says "Twitch" or "the VOD".
---

# Twitch Helix: verified behaviour

## Auth (src/app/twitch/helix.ts)
- App access token via client credentials: `POST https://id.twitch.tv/oauth2/token` with
  `client_id`, `client_secret`, `grant_type=client_credentials` → `{ access_token, expires_in }`.
- Every Helix call sends `Authorization: Bearer <token>` and `Client-Id`. Renew 60 s before
  expiry; on 401, fetch a new token and retry once.
- Public data only, so no user login. Consequence below (muted segments).
- Config: `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET` (app type *Confidential*); `your-…` = unset.

## Rate limits
`Ratelimit-Remaining` and `Ratelimit-Reset` (epoch **seconds**) on every response. On 429, or
remaining 0, refuse calls until reset. 10 s timeout per call. Stream lookups are cached per
channel (`streamRefreshSec`, default 120 s) and the last known live stream is kept on errors.

## Streams and VODs
- `GET /helix/streams?user_login=<channel>`: empty `data` = offline. Fields used: `id`
  (stream id), `user_id`, `user_login`, `started_at` (UTC ISO).
- `GET /helix/videos?user_id=<id>&type=archive&first=20`: match the live stream by
  **`stream_id` == stream `id`**. Verified live: the archive **already exists while the stream
  is still live**, and its duration grows ≈ time since `started_at`, so VOD offset ≈ elapsed.
- No matching archive: VODs disabled, not created yet, or deleted. The resolver retries after
  2, 5, 10, 30, 60 min (errors don't count as attempts), then records "none"; the UI offers a
  recheck. Offline channel or unknown stream → plays get no stream data, never an error.

## Timing (src/core/stream-timing.ts)
- Stream elapsed = estimatedStart − `streamLatencySec` (default 5) − `started_at`. Viewers
  hear the stream behind the broadcast, so wall-clock detection is late by the latency.
- VOD `t` = elapsed + `vodOffsetSec` (default −10, lands just before the song) + per-play
  adjustment; formatted `1h2m3s`: `https://www.twitch.tv/videos/<id>?t=1h2m3s`.
- Verified by the owner against a stream's on-screen track overlay: links landed on the songs.

## Muted / missing music (docs/decisions/0022)
- `muted_segments` is **always null with an app access token** (Helix reference; confirmed
  live). Precise muted-segment detection would need a user OAuth login.
- Many streamers send music only to the live audio track (OBS's separate VOD track), so the
  VOD has **no music at all** even where it isn't "muted". Seen live on one channel.
- So every VOD link carries a general "music may be silent" note; a silent section is never
  treated as an error.

## Testing
Unit tests mock fetch with fixtures in tests/fixtures/twitch. `npm run test:live` (needs the
two env vars; `TWITCH_LIVE_CHANNEL` optional) gets a token, looks a channel up and, if live,
finds its archive. No side effects.
