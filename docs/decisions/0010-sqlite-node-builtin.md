# 0010 — SQLite via Node's built-in `node:sqlite`

**Status:** Accepted

## Options
`node:sqlite` (built into Node); `better-sqlite3` (native addon); an ORM on top of either.

## Decision
`node:sqlite` (`DatabaseSync`), with plain SQL in a small repository module and numbered
migration files.

## Rationale
No native build step and no dependency. `better-sqlite3` relies on install scripts to fetch
or compile its binary, which npm blocks by default. The synchronous API suits a single-user
local app. The schema is small enough that an ORM adds more than it saves. Tests use
`:memory:` databases.
