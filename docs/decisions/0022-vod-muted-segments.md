# 0022 — No muted-segment detection with an app access token

**Status:** Accepted

## Context
Twitch mutes copyrighted music in VODs, which a music scrobbler will often link into. The spec
planned to compare each VOD link with Get Videos' `muted_segments` and add a note when the
target was muted. Twitch's API reference says `muted_segments` is always `null` when the
request uses an app access token. The app uses an app access token (client credentials),
because it only reads public data and needs no login.

## Options
1. **Keep the app access token; show a general "may be muted" note on every VOD link.**
2. Add a Twitch user login (authorization code flow, token refresh) to read muted segments.
3. Detect muting by fetching VOD audio: heavy and fragile.

## Decision
Option 1. Every VOD link carries the note "Twitch may have muted copyrighted music in this VOD,
so this part can be silent." A muted section is never an error.

## Rationale
The goal is that a link landing on a muted section doesn't confuse you, and a general note
meets that. Option 2 adds a browser login, a stored refresh token and its failure modes, only
to make the note more precise. If precise notes turn out to matter, option 2 can be added
later without changing how links are built.
