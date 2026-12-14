# 0013 — Preact for the review UI; esbuild for bundling

**Status:** Accepted

## Options
- **UI:** plain DOM code; Preact; React; Svelte.
- **Bundling:** Vite; esbuild; a dedicated extension framework (e.g. WXT, Plasmo).

## Decision
- The review UI uses Preact (TSX). One UI build is served by the local app and shown in the
  extension's side panel.
- esbuild bundles both the UI and the extension's entry points (service worker, offscreen
  document, side panel, options page). A short build script controls the output layout.

## Rationale
The review list has editable rows, filters and live updates. Preact gives component structure
at about 4 kB, with React-like code that is easy to read. Plain DOM code would get tangled
once rows are editable. esbuild is already in the dependency tree (via Vitest/Vite) and is
fast. A dedicated extension framework would hide the Manifest V3 details this project needs
to control precisely (offscreen document, tab capture).
