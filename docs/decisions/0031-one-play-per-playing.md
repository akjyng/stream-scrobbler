# 0031 — One play per playing of a song

**Status:** Accepted

## Context
Reloading the page moves the stream by several seconds, so the same song then implies another start
time. Beyond the 10 s tolerance that created a second entry for a song heard once.

## Options
1. Raise the tolerance.
2. Hide or delete one of two similar entries afterwards.
3. Join a match to the existing play whenever the two would overlap.

## Decision
Option 3. The play keeps the earliest start. Jumps of up to 60 s count as a pause, and a match that
joins this way doesn't confirm the play.

## Rationale
A song can't start again before it has nearly ended, so two overlapping entries are never right. A
higher tolerance would accept false matches as confirmation, which is what it guards against.
Joining also adds up the listening time from before and after the reload, where two entries could
each be too short to scrobble. The cost: a song restarted from the beginning halfway through is one
entry, not two.
