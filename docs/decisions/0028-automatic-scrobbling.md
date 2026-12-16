# 0028 — Automatic scrobbling of approved songs

**Status:** Accepted

## Context
Approving a song and then pressing *Scrobble approved* are two steps for one intention. But a
scrobble can't be undone through Last.fm's API, and recognition makes mistakes.

## Options
1. Send songs automatically once confirmed, without approval.
2. Send a song the moment it is approved.
3. Send approved songs automatically after a short delay, once they have finished playing.

## Decision
Option 3, off by default. The delay is a minute, and starts again if the song is edited.

## Rationale
Approval is the check against false matches, so it stays manual. Sending at once would make every
misclick permanent. A song still playing can change: its start time is refined with each match.
The button remains for sending at once. The delay is counted in memory, so after a restart it
starts again, which only makes a song a little later.
