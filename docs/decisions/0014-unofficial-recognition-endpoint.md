# 0014 — Recognition via an unofficial recognition endpoint, behind a provider interface

**Status:** Superseded by [0015](0015-recognition-provider-plugins.md). (It superseded [0008](0008-recognition-provider.md).)

## Context
Sampling a stream every 30 s means about 120 recognition requests per listening hour. Every
official option charges for that volume or doesn't fit:
- AudD: a small free allowance, then pay per request, or a flat monthly fee per stream.
- ACRCloud: a trial, then pay per recognition.
- AcoustID: free, but identifies whole files from their opening, not short excerpts.
- Self-hosted fingerprinting: only recognises songs you fingerprint yourself.

## Options
1. AudD per-clip (0008), with techniques to send fewer requests.
2. AudD stream monitoring at a flat monthly fee.
3. The undocumented recognition endpoint of a consumer music-recognition app: free and with no
   published quota. The audio
   signature is computed locally with an open-source implementation of the reverse-engineered
   algorithm, and only the signature is sent.

## Decision
Option 3, behind the same `Recogniser` interface as before.

## Rationale
- That service's catalogue and accuracy on short, noisy clips are very good.
- No per-request cost, so the fixed sampling interval (0009) doesn't need a budget.
- Only a fingerprint leaves the machine, never audio.

## Consequences and risks
- **It can break at any time.** The endpoint and signature format are undocumented and may
  change or be blocked without notice. When that happens, recognition shows as unavailable, and
  the fix is to update the signature/client code or switch provider. Because of the
  `Recogniser` interface, switching affects one module.
- **Terms.** Using the endpoint is probably outside that service's terms of service. That is accepted
  for a personal, low-volume tool. It is not suitable for redistribution or commercial use.
- **Licensing.** The signature implementation's licence must be compatible with this project.
  It is checked when the library is chosen.
- Responses are validated at runtime (0011), so silent shape changes become clear errors.
