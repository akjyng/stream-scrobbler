# 0019 — Repository layout: npm workspaces

**Status:** Accepted

## Options
Separate repositories for every package; one package with sub-folders; **an npm workspace
monorepo**; pnpm/Turborepo.

## Decision
An npm workspace. The root package is the local app and extension; `packages/` holds
`provider-api`, `provider-testkit`, `provider-fake` and `provider-audd`. TypeScript project
references give each package its own build output. Shared lint and test configuration stays
at the root.

## Rationale
The contract and the providers that ship with the core change together, so one repository
keeps them consistent. Workspaces are built into npm (0002), so no new tools. Third-party
providers live in their own repositories and depend on the published (or locally packed)
`provider-api`, which proves the contract works from outside.

## Consequences
`provider-api` must be packable on its own (its own `package.json`, build and types) even
before it is published anywhere.
