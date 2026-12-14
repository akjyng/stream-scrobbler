# Livestream Scrobbler

Identifies songs played on a Twitch livestream (via AudD's streams API), stores
confirmed matches locally, lets you review/edit/approve them, and scrobbles approved
tracks to Last.fm.

> Status: early development — project skeleton only; nothing functional yet.

## Requirements
- Node.js 22+ (developed on 26) and npm
- [gitleaks](https://github.com/gitleaks/gitleaks) (used by the pre-commit secret scan)

## Setup
```bash
git clone <this repo> && cd stream-scrobbler
git config core.hooksPath .githooks     # enable the gitleaks pre-commit hook
npm install
cp .env.example .env                    # then fill in your API credentials
```

## Development commands
```bash
npm test             # unit tests (Vitest); external APIs are mocked
npm run test:live    # opt-in live checks against real APIs (needs credentials in .env)
npm run typecheck    # tsc --noEmit, strict mode
npm run lint         # ESLint with type-aware typescript-eslint rules
npm run check        # typecheck + lint + unit tests (run before committing)
npm run build        # compile src/ to dist/
```

## Project docs
- `SPEC.md` — product specification (features, architecture, domain rules)
- `docs/decisions/` — design decisions and their rationale
