import { defineConfig } from "vitest/config";

// Workspace packages export a "source" condition pointing at their TypeScript sources,
// so tests run against source without building dist/ first.
const resolve = { conditions: ["source"] };

// Projects: "unit" (default, external APIs mocked), "live" (opt-in, real APIs, LIVE=1) and
// "browser" (opt-in, the review page in headless Chromium, BROWSER=1).
// `npm test` runs unit only; `npm run test:live` and `npm run test:browser` run the others.
export default defineConfig({
  resolve,
  ssr: { resolve: { conditions: ["source"], externalConditions: ["source"] } },
  test: {
    projects: [
      {
        extends: true,
        test: { name: "unit", include: ["tests/unit/**/*.test.ts", "packages/*/test/**/*.test.ts"] },
      },
      {
        extends: true,
        test: { name: "live", include: process.env.LIVE ? ["tests/live/**/*.test.ts", "packages/*/test-live/**/*.test.ts"] : [] },
      },
      {
        extends: true,
        test: { name: "browser", include: process.env.BROWSER ? ["tests/browser/**/*.test.ts"] : [], testTimeout: 20_000, hookTimeout: 60_000 },
      },
    ],
    passWithNoTests: true,
  },
});
