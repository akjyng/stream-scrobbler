import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkSigned, updateManifest } from "../../scripts/lib/release.mjs";
import { VERSION } from "../../src/index.js";

const json = (path: string) => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8")) as Record<string, unknown>;
const ID = "livestream-scrobbler@akjyng.github.io";
const manifest = { version: "0.2.0", browser_specific_settings: { gecko: { id: ID, strict_min_version: "140.0" } } };

describe("release versions", () => {
  it("are the same for the app and both extensions", () => {
    const versions = ["package.json", "extension/manifest.json", "extension/manifest.firefox.json"].map((f) => json(f).version);
    expect(new Set([...versions, VERSION]).size).toBe(1);
  });
});

describe("updateManifest", () => {
  it("points Firefox at this version's signed file, with its hash", () => {
    expect(updateManifest(manifest, Buffer.from("abc"), "https://github.com/o/r")).toEqual({
      addons: {
        [ID]: {
          updates: [
            {
              version: "0.2.0",
              update_link: "https://github.com/o/r/releases/download/v0.2.0/livestream-scrobbler-firefox-0.2.0.xpi",
              update_hash: "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
              applications: { gecko: { strict_min_version: "140.0" } },
            },
          ],
        },
      },
    });
  });
});

describe("checkSigned", () => {
  const files = ["manifest.json", "META-INF/mozilla.rsa"];
  it("accepts a signed file of this version", () => {
    expect(checkSigned(files, manifest, manifest)).toBeUndefined();
  });
  it("refuses an unsigned file, another add-on or another version", () => {
    expect(checkSigned(["manifest.json"], manifest, manifest)).toMatch(/isn't signed/);
    expect(checkSigned(files, { ...manifest, version: "0.1.0" }, manifest)).toMatch(/0\.1\.0/);
    expect(checkSigned(files, { ...manifest, browser_specific_settings: { gecko: { id: "x@y" } } }, manifest)).toMatch(/x@y/);
  });
});
