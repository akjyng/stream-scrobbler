# Livestream Scrobbler

Identifies songs played on a Twitch livestream (via AudD's streams API), stores
confirmed matches locally, lets you review/edit/approve them, and scrobbles approved
tracks to Last.fm.

> Status: early development — project skeleton only; nothing functional yet.

## Requirements
- Python 3.12+
- [gitleaks](https://github.com/gitleaks/gitleaks) (used by the pre-commit secret scan)

## Setup
```bash
git clone <this repo> && cd stream-scrobbler
git config core.hooksPath .githooks     # enable the gitleaks pre-commit hook
python3 -m venv .venv
.venv/bin/pip install -e '.[dev]'
cp .env.example .env                    # then fill in your API credentials
```

## Running tests
```bash
.venv/bin/pytest            # unit tests; external APIs are mocked
.venv/bin/pytest --live     # also run opt-in live checks (needs real credentials in .env)
```

## Project docs
- `SPEC.md` — product specification (features, architecture, domain rules)
- `docs/decisions/` — design decisions and their rationale
