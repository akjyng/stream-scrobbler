# 0020 — Default daily cap for providers billed per request

**Status:** Accepted

## Context
Capture runs as long as a stream is open. At the default 30-second interval that is 120
clips an hour. With a provider that bills every request (the bundled AudD provider, once its
free trial is used), a forgotten tab could run up a real bill overnight.

## Options
1. No cap unless you set one (what the spec said before).
2. **A conservative default cap for `billing: "per-request"` providers only.**
3. Refuse to use a per-request provider until you set a cap.

## Decision
Option 2: a default daily cap of 100 requests for providers that declare
`billing: "per-request"`. Your own cap for that provider, including 0, always replaces it.
`free` and `quota` providers have no default cap (a quota provider stops at its own quota).

## Rationale
100 clips is about 50 minutes of listening at the default interval: enough to try a
provider, small enough that a mistake costs little. Option 3 adds a setup step before anything
works, and option 1 leaves the risk with you. When the cap is reached, capture pauses until
older calls leave the 24-hour window, and the extension shows why.
