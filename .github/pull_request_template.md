## What this changes and why

<!-- A short description. Link the issue it addresses, if any. -->

## Checklist

- [ ] `npm run check` passes (typecheck, lint, unit tests)
- [ ] New pure logic has tests, written first
- [ ] External APIs are mocked in tests; any live check is opt-in (`npm run test:live`)
- [ ] No secrets, tokens or personal data in code, fixtures or commit messages
- [ ] README, docs/guide.md or SPEC.md updated if behaviour or setup changed

### If this adds or changes a recognition provider

- [ ] Default export implements `RecognitionProvider`; `apiVersion` matches the app
- [ ] Passes the conformance suite from `@stream-scrobbler/provider-testkit`
- [ ] Manifest is accurate: `official` (false for unofficial or undocumented services),
      `billing`, `minIntervalSec`, audio format, capabilities
- [ ] Settings are declared in the manifest (secrets as `type: "secret"`); nothing else is read
      from the environment or disk
- [ ] README says what leaves the machine and to whom, the cost, how to get credentials, and
      any terms-of-use or breakage risks
- [ ] No install scripts; network calls only inside `recognise`, through `ctx.fetch`
- [ ] Built in (official, documented service) or a separate package (see CONTRIBUTING.md)?
      Which, and why:
