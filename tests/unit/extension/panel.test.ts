import { describe, expect, it } from "vitest";
import { reviewPageUrl } from "../../../extension/src/lib/panel.js";

describe("reviewPageUrl", () => {
  it.each([
    ["http://127.0.0.1:8790", "http://127.0.0.1:8790/"],
    ["http://localhost:9000/api/x", "http://localhost:9000/"],
    ["http://[::1]:8790", "http://[::1]:8790/"],
  ])("frames the app's page at %s", (input, url) => {
    expect(reviewPageUrl(input)).toBe(url);
  });

  it.each(["https://example.com", "http://192.168.1.5:8790", "javascript:alert(1)", "not a url", "http://127.0.0.1.evil.example:8790"])(
    "refuses %s (only a loopback app is framed)", (input) => {
      expect(reviewPageUrl(input)).toBeUndefined();
    });
});
