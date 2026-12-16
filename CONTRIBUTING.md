# Contributing

Issues and pull requests are welcome. Most contributions fall into one of these:

- **Suggesting a recognition provider:** open an issue with the *Provider request* template.
- **Contributing a provider:** read [Writing a provider](#writing-a-provider), then open a pull
  request; the template has a checklist.
- **Bug fixes and features:** open an issue first for anything large, so we can agree on the
  approach.

## Development

```bash
npm install
npm run check          # typecheck + lint + unit tests; must pass before every commit
npm run test:browser   # review page in headless Chromium (first: npx playwright install chromium)
npm run test:live      # opt-in checks against real APIs (needs credentials in .env)
```

- TypeScript strict mode everywhere; no `any`.
- Pure logic (timing, eligibility, confirmation, parsing) is test-driven: write the failing test
  first. External APIs are mocked in unit tests with fixtures shaped like real responses.
- Never commit secrets. They go in `.env`, which is ignored; `.env.example` has placeholders. A
  pre-commit hook runs gitleaks: enable it with `git config core.hooksPath .githooks`.
- Commit messages say what changed and why.

## Writing a provider

A provider turns a short audio clip into a song match. It's an npm package whose default
export implements `RecognitionProvider` from `@stream-scrobbler/provider-api` (see SPEC.md §3.2):

```ts
import type { RecognitionProvider } from "@stream-scrobbler/provider-api";

const provider: RecognitionProvider = {
  manifest: {
    id: "example",                 // unique, lowercase
    name: "Example",
    version: "1.0.0",
    apiVersion: 1,
    description: "What it is, what it costs, what leaves the machine.",
    official: true,                // false if it uses an undocumented or unofficial service
    audio: { sampleRate: 16000, channels: 1, clipLengthSec: { min: 5, max: 15, default: 10 } },
    limits: { minIntervalSec: 20, billing: "free" },
    settings: [{ key: "apiToken", label: "API token", required: true, type: "secret" }],
    capabilities: { songOffset: true, duration: false },
  },
  create(ctx) {
    return {
      async recognise(clip, { signal }) {
        // clip.pcm is interleaved 16-bit PCM at the manifest's rate and channel count.
        // Use ctx.fetch (not the global fetch) and honour `signal`.
        // Return { kind: "match", track }, { kind: "no-match" } or { kind: "error", reason, message };
        // don't throw for expected failures.
        return { kind: "no-match" };
      },
    };
  },
};
export default provider;
```

**Covers (optional).** If the service sends an album cover, put its address in `track.artworkUrl`.
If it can look covers up without a recognition request, implement `findArtwork(track, { fetch,
signal })` next to `create`. The app only loads images from the servers in `COVER_DOMAINS`
(`src/app/metadata/artwork.ts`), so a provider with its own image server needs an entry there.

Requirements for a provider to be accepted:

1. **Conformance:** it passes the shared suite from `@stream-scrobbler/provider-testkit`
   (`describeConformance(provider, …)` from `@stream-scrobbler/provider-testkit/vitest`), with HTTP mocked from fixtures of real responses.
2. **Honest manifest:** `official: false` for anything using an undocumented API or one whose
   terms don't allow this use; accurate `billing` and `minIntervalSec`; settings declared
   so the settings form can be generated (secrets as `type: "secret"`).
3. **README:** what the provider sends off the machine (audio, a fingerprint, …) and to whom,
   what it costs, how to get credentials, and any terms-of-use or breakage risks.
4. **No surprises:** no install scripts, no network calls outside `recognise`, no reading of
   files or environment variables beyond its declared settings.
5. **Licence:** a built-in provider is contributed under this project's MIT licence. An
   installable provider keeps its own licence (it is a separate package the app only loads).

### Built in, or installable?

- **Built in** (a package under `packages/`, loaded for everyone): providers using official,
  documented services. Add it to `BUILT_IN_PROVIDERS` in `src/app/providers/config.ts` and as a
  dependency of the app.
- **Separate package** (its own repository): providers using unofficial services, or with heavy
  dependencies. Users make it installable from the Providers page by adding its folder to
  `available` in `data/providers.json`:
  ```json
  { "available": [{ "package": "my-provider", "source": "/path/to/my-provider", "name": "My provider" }] }
  ```
  The folder must contain the **built** package (install scripts don't run).
