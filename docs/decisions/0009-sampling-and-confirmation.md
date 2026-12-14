# 0009 — Fixed-interval sampling; confirmation by agreeing start times

**Status:** Accepted

## Sampling
**Options:** a fixed interval; adaptive (sample until a match, then wait for the song's
expected end).
**Decision:** a fixed, configurable interval (default one 10 s clip every 30 s).
**Rationale:** simple and predictable, and it notices skipped or cut-short songs and talk
breaks that an adaptive scheme would sleep through. It sends more recognition requests
(≈120 per listening hour), which the usage counter makes visible. With the provider in 0014
they cost nothing, but they should stay polite (see SPEC §7).

## Confirmation and deduplication
**Options:** any single match; two matching clips; two matching clips whose timing is
consistent.
**Decision:** a play is confirmed when at least two match observations of the same song agree
on the **implied start** (`capturedAt − timecode`) within a tolerance (default 10 s).
Observations that agree are merged into one entry; the same song with a different implied
start is a separate play.
**Rationale:** timing agreement rejects most false positives caused by talk-over (a wrong
match rarely has a consistent timecode), and it handles repeats of the same song naturally.
Single matches are kept as *unconfirmed* rather than discarded, so nothing is silently lost.
All thresholds are configurable.
