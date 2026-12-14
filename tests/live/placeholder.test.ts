import { expect, it } from "vitest";

// Live checks only run via `npm run test:live` (LIVE=1); they need real credentials in .env.
it("live checks are opt-in", () => {
  expect(process.env.LIVE).toBe("1");
});
