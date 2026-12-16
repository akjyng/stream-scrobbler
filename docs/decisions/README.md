# Design decisions

Short records of significant design choices: the context, the options considered,
what was chosen and why. New decisions get the next number; a decision that is later
replaced is marked **Superseded** and links to its replacement rather than being deleted.

| #    | Decision                                                       | Status   |
|------|----------------------------------------------------------------|----------|
| 0001 | [TypeScript on Node.js, strict mode](0001-typescript-on-node.md) | Accepted |
| 0002 | [npm as package manager](0002-npm.md)                          | Accepted |
| 0003 | [tsc for builds and type checks, tsx for running](0003-tsc-and-tsx.md) | Accepted |
| 0004 | [Vitest, with live API checks opt-in](0004-vitest-and-live-checks.md) | Accepted |
| 0005 | [ESLint with type-aware typescript-eslint rules](0005-eslint.md) | Accepted |
| 0006 | [gitleaks secret scan as a versioned pre-commit hook](0006-secret-scan-hook.md) | Accepted |
| 0007 | [Browser extension for capture, local app for everything else](0007-extension-plus-local-app.md) | Accepted |
| 0008 | [Recognition via AudD's per-clip endpoint, behind a provider interface](0008-recognition-provider.md) | Superseded by 0014 |
| 0009 | [Fixed-interval sampling; confirmation by agreeing start times](0009-sampling-and-confirmation.md) | Accepted |
| 0010 | [SQLite via Node's built-in `node:sqlite`](0010-sqlite-node-builtin.md) | Accepted |
| 0011 | [Fastify for the local HTTP server; zod for runtime validation](0011-fastify-and-zod.md) | Accepted |
| 0012 | [Protecting the local app: loopback only, pairing token, strict CORS](0012-localhost-security.md) | Accepted |
| 0013 | [Preact for the review UI; esbuild for bundling](0013-ui-and-extension-build.md) | Accepted |
| 0014 | [Recognition via an unofficial recognition endpoint, behind a provider interface](0014-unofficial-recognition-endpoint.md) | Superseded by 0015 |
| 0015 | [Recognition providers as plugins behind a versioned interface](0015-recognition-provider-plugins.md) | Accepted |
| 0016 | [Loading providers: npm packages from a config file, in-process, no remote install](0016-provider-loading.md) | Accepted |
| 0017 | [Bundled provider: AudD (AcoustID assessed)](0017-bundled-provider-audd.md) | Accepted |
| 0018 | [Metadata lookup stays internal, not pluggable](0018-metadata-lookup-internal.md) | Accepted |
| 0019 | [Repository layout: npm workspaces](0019-npm-workspaces.md) | Accepted |
| 0020 | [Default daily cap for providers billed per request](0020-default-daily-cap.md) | Accepted |
| 0021 | [Firefox support: capture the player element](0021-firefox-capture.md) | Accepted |
| 0022 | [No muted-segment detection with an app access token](0022-vod-muted-segments.md) | Accepted |
| 0023 | [Review page security](0023-review-page-security.md) | Accepted |
| 0024 | [Scrobble each play at most once](0024-scrobble-at-most-once.md) | Accepted |
| 0025 | [Windows desktop app with a tray icon](0025-desktop-app.md) | Accepted |
| 0026 | [Fewer clips once a song is confirmed](0026-fewer-clips-once-confirmed.md) | Accepted |
| 0027 | [Automatic listening in Firefox](0027-automatic-listening.md) | Accepted |
| 0028 | [Automatic scrobbling of approved songs](0028-automatic-scrobbling.md) | Accepted |
| 0029 | [Last.fm and Twitch keys in the settings page](0029-api-keys-in-settings.md) | Accepted |
| 0030 | [Backup as a file that adds missing songs](0030-backup-and-restore.md) | Accepted |
| 0031 | [One play per playing of a song](0031-one-play-per-playing.md) | Accepted |
