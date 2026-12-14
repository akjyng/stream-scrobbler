# 0016 — Loading providers: npm packages from a config file, in-process, no remote install

**Status:** Accepted

## Options
1. Providers as dependencies of the core's `package.json`.
2. **npm packages installed into a separate provider directory and listed in a config file**,
   loaded at startup.
3. Downloading provider code from a registry or URL from inside the app.
4. Running providers out-of-process (child process / worker / separate service).

## Decision
Option 2, in-process.
- User-installed providers go in `data/providers/` (a plain npm project, git-ignored), so they
  never become core dependencies. Bundled providers resolve from the core's workspace.
- `data/providers.json` lists the packages to load and the active one.
- At startup each listed package is imported, its manifest validated (zod), its `apiVersion`
  checked, and duplicate ids rejected. Failures are isolated and shown in the UI.

Remote install (option 3) is a future idea, with its risks listed in SPEC §13.
Out-of-process isolation (option 4) is noted there as a prerequisite for it.

## Rationale
It uses npm's normal install, versioning and lockfile machinery, which users and provider
authors already know. Keeping providers out of the core's dependencies means the core can be
distributed without any particular provider. In-process loading is simple and fast, and it's
acceptable while users install providers themselves, deliberately.

## Consequences
- **Providers are trusted code:** they can read files, settings and secrets and use the
  network. The UI marks providers that declare themselves unofficial. Users should only
  install providers they trust.
- Changing the provider list requires a restart.
