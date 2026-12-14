# 0005 — ESLint with type-aware typescript-eslint rules

**Status:** Accepted

## Options
ESLint + typescript-eslint; Biome (faster, but no type-aware rules).

## Decision
ESLint (flat config) with typescript-eslint's `strictTypeChecked` preset, using the
TypeScript project service. No formatter for now.

## Rationale
Type-aware rules catch bugs this project is prone to: un-awaited promises in polling loops
and unsafe `any` values flowing out of parsed API JSON. A formatter (e.g. Prettier) can be
added if diffs get noisy.
