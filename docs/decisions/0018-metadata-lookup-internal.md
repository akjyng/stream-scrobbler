# 0018 — Metadata lookup stays internal, not pluggable

**Status:** Accepted

## Context
Recognition providers don't always return track duration, which Last.fm eligibility needs. The
core fills it in from the iTunes Search API and then Last.fm `track.getInfo`. Should these
lookups be plugins too?

## Options
1. Pluggable metadata sources using the same plugin mechanism.
2. **An internal `MetadataSource` interface with a fixed chain** (iTunes Search → Last.fm).

## Decision
Option 2. Providers can already return duration and other metadata themselves; their values
take precedence. The internal chain only fills gaps.

## Rationale
- The two sources are official, free, stable and low-volume (one lookup per new track,
  cached). There are no terms or cost pressures that would make users want to swap them.
- There's no demand yet for other sources. A second plugin type would double the contract,
  loading and settings surface to maintain.
- The internal interface keeps the door open: making it pluggable later is a contained change.

## Revisit when
A needed source has cost or terms trade-offs (e.g. a paid metadata API), or users ask to add
sources such as MusicBrainz or Discogs.
