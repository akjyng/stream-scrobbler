# 0003 — tsc for builds and type checks, tsx for running

**Status:** Accepted

## Options
- Compile with `tsc` and run `dist/`.
- Run sources with `tsx`.
- Use Node's built-in type stripping.

## Decision
`tsc` is the type checker (`npm run typecheck`) and the build (`npm run build`, using
`tsconfig.build.json` → `dist/`). `tsx` runs TypeScript sources directly during development.

## Rationale
Node's type stripping does no type checking and rejects some TypeScript syntax (e.g. enums,
parameter properties). `tsx` handles all of it, and `tsc --noEmit` stays the strict check.
