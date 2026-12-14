# 0017 — Bundled provider: AudD (AcoustID assessed)

**Status:** Accepted

## Context
The core ships one legitimate provider so it's useful out of the box. Requirements: identify a
5–12 s excerpt taken from anywhere in a song, including with background talk, ideally
reporting the position within the song.

## Assessment
| | AudD (standard endpoint) | AcoustID |
|---|---|---|
| Identifies short mid-song excerpts | Yes | **No.** It fingerprints whole recordings from their start (Chromaprint, first ~2 minutes); its FAQ says it can't identify short snippets |
| Position within song | Yes (`timecode`) | No |
| Catalogue | Large commercial catalogue | Community database linked to MusicBrainz |
| Cost | A small free allowance, then paid per request | Free for non-commercial use |
| Terms | Official, documented API | Official, documented API |
| Auth | Single API token | API key |

## Decision
AudD, as `@stream-scrobbler/provider-audd`. It encodes the PCM as WAV, uses `return=` for
duration metadata, maps `result=null` to `no-match` and `timecode` to the song offset, and
declares `billing: "per-request"` with an optional daily cap.

## Rationale
AcoustID is free and open, but it solves a different problem: identifying files you already
have. It can't do snippet recognition, which this app depends on. AudD meets the functional
requirements and is officially supported.

## Consequences
After the free allowance, every clip costs money, which the UI makes visible. Other providers
can be installed alongside it (0015, 0016).
