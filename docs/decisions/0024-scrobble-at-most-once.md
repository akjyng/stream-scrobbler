# 0024 — Scrobble each play at most once

**Status:** Accepted

## Context
A scrobble can't be undone through the API, and a duplicate shows on the user's profile as a
second play. Sending can fail halfway: the network drops after Last.fm received the request,
Last.fm's answer can't be read, or the app is stopped while a batch is in flight.

## Options
1. **At most once:** when in doubt, don't resend. Mark the play *failed* with a note to check
   the profile; the user re-approves it if it's missing.
2. At least once: resend until a clear "accepted" arrives. Risks duplicates.
3. Ask Last.fm whether the scrobble exists (user.getRecentTracks) before resending. More
   requests, and recent tracks can lag or be corrected (a different artist spelling).

## Decision
Option 1. The ids being sent are stored before the request and cleared after the answer is
recorded; on start, any left over are marked *failed*. Transient errors that clearly mean
"not received" (HTTP 5xx, Last.fm's offline/unavailable codes, network errors before a
response) keep the plays approved for a later pass.

## Rationale
A missing scrobble is easy to fix by hand (re-approve); a duplicate needs deleting on the
website. Doubtful cases should be rare, and the note tells the user exactly what to check.
Option 3 can be added later if doubtful cases turn out to be common.
