# 0026 — Fewer clips once a song is confirmed

**Status:** Accepted

## Context
A clip every 30 seconds means about seven requests for a typical song, and providers such as
AudD bill each one. Two matches confirm a song; most of the rest repeat what is already known.

## Options
1. Stop until the song should end. Fewest requests, but a song skipped early hides the next one
   for minutes, and the heard time stops growing, so songs never qualify for scrobbling.
2. Space clips out after confirmation, with a cap, aiming for the moments that matter: when the
   song qualifies, and just after it ends.
3. Keep a fixed interval and let the user raise it. Slows down confirming every song.

## Decision
Option 2, with a 75-second cap. The app works out the time and returns it as `nextClipAt` with
each match; the extension only obeys it, so the rule can change without a new extension.

## Consequences
- In a simulated 12-song, 40-minute set, 79 clips became 49, with the same songs found and all
  of them still eligible.
- If a song is skipped, the next one can be noticed up to 75 s late instead of 30 s. Its start
  time is still right, but less of it counts as heard, so a short song may not qualify.
- The cap stays below the gap that ends a play (90 s), so pauses and misses work as before.
