# 0008 — Recognition via AudD's per-clip endpoint, behind a provider interface

**Status:** Superseded by [0014](0014-unofficial-recognition-endpoint.md)

## Context
Recognition needs a large fingerprint catalogue, which only a service can provide.

## Options
- **AudD** standard endpoint: one request per clip, single API token, a small free allowance
  and then pay per request. Returns `timecode` (position in the song), which is needed to
  estimate start times.
- **ACRCloud**: similar capability; HMAC-signed requests; free access is a trial or limited tier.
- **An unofficial endpoint** of a consumer music-recognition app: no official web API; the
  official SDK only works inside native mobile/desktop apps. Free libraries use a
  reverse-engineered private API.

## Decision
AudD's standard endpoint behind a `Recogniser` interface (`recognise(clip) → match | none`).
Only official APIs are used. ACRCloud can be added as a second implementation.

## Rationale
Per-request pricing fits intermittent personal listening better than per-stream monthly
pricing. A reverse-engineered API could break without notice and likely breaks the provider's
terms. The interface keeps the provider swappable and makes the pipeline testable with a fake.

## Consequences
Every clip costs a request, so the app tracks usage and has a daily cap (see SPEC §7).
