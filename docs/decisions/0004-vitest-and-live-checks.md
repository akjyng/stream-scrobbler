# 0004 — Vitest, with live API checks opt-in

**Status:** Accepted

## Options
Vitest; Jest (with ts-jest or SWC); Node's built-in `node:test`.

## Decision
Vitest, configured as two projects:
- **unit** (default, `npm test`) — `tests/unit/`; all external APIs are mocked.
- **live** (`npm run test:live`) — `tests/live/`; calls the real APIs and needs credentials
  in `.env`. Its files are only included when `LIVE=1`, so `npm test` never hits the network.

## Rationale
Vitest runs TypeScript and ESM with no extra transform setup (Jest's ESM support is still
awkward). It has built-in mocking and fake timers, which much of this project's logic
needs: start-time estimation, confirmation windows and retry back-off all depend on time.
Keeping the live checks separate keeps the default run fast, free of network calls and free
of API quota use.
