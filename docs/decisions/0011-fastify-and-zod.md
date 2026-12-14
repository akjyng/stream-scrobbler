# 0011 — Fastify for the local HTTP server; zod for runtime validation

**Status:** Accepted

## Options
Node's `http` module; Express; Hono; Fastify.

## Decision
Fastify, with zod schemas validating every external payload: extension requests, provider
manifests and settings, iTunes Search, Twitch and Last.fm responses. Each recognition provider
validates its own service's responses.

## Rationale
Fastify's `inject()` makes API tests fast and needs no open ports. It has good TypeScript
types, and it handles multipart (clip uploads) and static files with official plugins.
TypeScript types don't check JSON at runtime; zod parses it into typed values, and turns
API shape changes into clear errors instead of `undefined` deep in the logic.
