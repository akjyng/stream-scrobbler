# 0006 — gitleaks secret scan as a versioned pre-commit hook

**Status:** Accepted

## Options
- The `pre-commit` framework with its gitleaks hook.
- A plain hook script kept in the repo and enabled with `core.hooksPath`.

## Decision
`.githooks/pre-commit` runs `gitleaks git --pre-commit --staged` on staged changes. Each
clone enables it once with `git config core.hooksPath .githooks`.

The hook only scans for secrets. Type checking, linting and tests run through
`npm run check` instead.

## Rationale
No extra framework or network fetch is needed, and the hook works before `npm install`. It
fails closed: if gitleaks isn't installed, the commit is blocked.

## Consequences
`core.hooksPath` is per-clone configuration, so a clone that skips the README setup step has
no secret scan. Secrets belong only in `.env`, which is git-ignored, and `.env.example`
holds placeholders.
