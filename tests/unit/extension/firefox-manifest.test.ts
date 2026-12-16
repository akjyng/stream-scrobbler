import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (name: string) => JSON.parse(readFileSync(new URL(`../../../extension/${name}`, import.meta.url), "utf8")) as Record<string, unknown>;

describe("Firefox manifest", () => {
  const manifest = read("manifest.firefox.json");

  it("declares what it sends, on a Firefox version that asks for consent", () => {
    // The id and update_url must never change once published: installed copies rely on both.
    expect(manifest.browser_specific_settings).toEqual({
      gecko: {
        id: "livestream-scrobbler@akjyng.github.io",
        strict_min_version: "140.0",
        update_url: "https://github.com/akjyng/stream-scrobbler/releases/latest/download/updates.json",
        data_collection_permissions: { required: ["websiteContent", "browsingActivity"] },
      },
    });
  });

  it("points at icons that exist", () => {
    for (const path of Object.values(manifest.icons as Record<string, string>)) {
      expect(existsSync(new URL(`../../../extension/${path}`, import.meta.url))).toBe(true);
    }
  });

  it("has the same version as the Chrome manifest", () => {
    expect(manifest.version).toBe(read("manifest.json").version);
  });
});
