import { defineConfig } from "vitest/config";

// Two projects: "unit" (default, external APIs mocked) and "live" (opt-in, real APIs).
// `npm test` runs unit only; `npm run test:live` runs live checks with LIVE=1.
export default defineConfig({
  test: {
    projects: [
      { test: { name: "unit", include: ["tests/unit/**/*.test.ts"] } },
      { test: { name: "live", include: process.env.LIVE ? ["tests/live/**/*.test.ts"] : [] } },
    ],
    passWithNoTests: true,
  },
});
