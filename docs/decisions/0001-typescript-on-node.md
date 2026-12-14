# 0001 — TypeScript on Node.js, strict mode

**Status:** Accepted

## Context
The scrobbler talks to three HTTP APIs (AudD, Twitch Helix, Last.fm), stores matches in
SQLite and serves a small local review page. A browser extension that recognises audio
in a tab is a possible later addition. An initial skeleton was written in Python; the
project switched before any application code existed.

## Options
- **Python** — readable, built-in `sqlite3`, good HTTP libraries.
- **TypeScript on Node.js** — one language for the server and any future browser
  extension, so types and pure logic (start-time estimation, scrobble rules) can be shared.
- **Go** — single binary, but nothing to share with a browser extension.

## Decision
TypeScript everywhere, on Node.js, ESM only (`"type": "module"`, `NodeNext` resolution),
with `strict: true` plus `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`,
`noImplicitOverride` and `noFallthroughCasesInSwitch`.

## Consequences
- The extra strictness flags make array/record access and optional fields explicit, which
  matters when handling loosely-shaped JSON from external APIs.
- API responses still need runtime validation; static types alone don't check them.
