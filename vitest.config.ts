import { defineConfig } from "vitest/config";

// Workspace packages export a "source" condition pointing at their TypeScript sources,
// so tests run against source without building dist/ first.
const resolve = { conditions: ["source"] };

// Two projects: "unit" (default, external APIs mocked) and "live" (opt-in, real APIs).
// `npm test` runs unit only; `npm run test:live` runs live checks with LIVE=1.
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
    ],
    passWithNoTests: true,
  },
});
