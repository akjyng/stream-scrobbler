# 0015 — Recognition providers as plugins behind a versioned interface

**Status:** Accepted. Supersedes [0014](0014-unofficial-recognition-endpoint.md).

## Context
Every recognition service has trade-offs in cost, limits, accuracy and terms. Some users will
want a paid official service, others something else, and services change or disappear. Tying
the core to one service, or to one service's fingerprint format, makes all of that a code
change in the core.

## Options
1. One built-in provider behind an internal interface (0008/0014).
2. Several built-in providers selectable in settings.
3. **Plugins:** providers are separate npm packages implementing a small, stable contract,
   and users choose which to install.

## Decision
Option 3. The contract lives in `@stream-scrobbler/provider-api` (types and an integer API
version, no runtime dependencies). It's defined in SPEC §3.2.
- Providers **declare their requirements** in a manifest: settings (e.g. API keys), audio
  format (sample rate, channels, clip length range), limits (minimum interval, hourly/daily
  caps, billing model) and capabilities (song offset, duration).
- Providers receive **raw 16-bit PCM** in the format they asked for, and do their own encoding
  or fingerprinting. The core assumes nothing about any service's wire format.
- Results are a typed union (`match` / `no-match` / `error` with a reason). "No match" is a
  normal result.
- The host enforces the declared limits and timeouts; it does not trust providers to.
- The core ships only a fake provider (for tests) and one legitimate provider (0017). Other
  providers live in their own packages and repositories.

## Rationale
- A provider that breaks, or a service that changes its terms, affects one package rather than
  the core.
- The confirmation logic only needs artist, title and optionally the song offset, so a small
  contract is enough.
- Building against the fake provider first keeps the core testable without any network.
- Separate packages make licensing and trust boundaries explicit.

## Consequences
- The contract has to stay stable. Breaking changes need an API version bump, and the host
  refuses versions it doesn't support.
- Providers without song offsets get weaker confirmation and approximate start times (SPEC §4).
- Providers run in-process and are trusted code (0016).
