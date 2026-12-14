# 0012 — Protecting the local app: loopback only, pairing token, strict CORS

**Status:** Accepted

## Context
Any web page in the browser can send requests to `http://127.0.0.1:<port>`. Without
protection, a malicious page could submit fake clips, approve entries or trigger scrobbles.

## Decision
- Bind to `127.0.0.1` only.
- State-changing endpoints require a pairing token. The app generates it on first run
  (stored in SQLite), and you paste it into the extension's options once.
- CORS allows only the extension's origin and the app's own pages.
- The review UI served by the app gets the token through its same-origin page; other
  origins can't read it.

## Consequences
One manual pairing step during setup.
