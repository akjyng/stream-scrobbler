import { describe, expect, it } from "vitest";
import { openDatabase } from "../../src/app/db/database.js";
import { Repository } from "../../src/app/db/repository.js";
import { DEFAULT_APP_SETTINGS, loadAppSettings } from "../../src/app/app-settings.js";
import { loadConfig, originChecker } from "../../src/app/config.js";

describe("loadConfig", () => {
  it("applies defaults", () => {
    expect(loadConfig({})).toEqual({ port: 8790, dataDir: "data", dbPath: "data/scrobbler.db", extensionId: undefined });
  });

  it("reads overrides", () => {
    const c = loadConfig({ SCROBBLER_PORT: "9000", SCROBBLER_DATA_DIR: "/tmp/x", SCROBBLER_EXTENSION_ID: "abcdefghijklmnopabcdefghijklmnop" });
    expect(c).toMatchObject({ port: 9000, dataDir: "/tmp/x", dbPath: "/tmp/x/scrobbler.db", extensionId: "abcdefghijklmnopabcdefghijklmnop" });
  });

  it.each([
    ["port out of range", { SCROBBLER_PORT: "70000" }],
    ["malformed extension id", { SCROBBLER_EXTENSION_ID: "not-an-id" }],
  ])("rejects %s with a readable message", (_n, env) => {
    expect(() => loadConfig(env)).toThrow(/SCROBBLER_/);
  });
});

describe("originChecker", () => {
  const ext = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
  it("allows the app's own pages and, without a configured id, any extension", () => {
    const allowed = originChecker({ port: 8790, extensionId: undefined });
    expect(allowed("http://127.0.0.1:8790")).toBe(true);
    expect(allowed("http://localhost:8790")).toBe(true);
    expect(allowed(ext)).toBe(true);
    expect(allowed("https://evil.example")).toBe(false);
    expect(allowed("http://127.0.0.1:9999")).toBe(false);
  });

  it("allows only the configured extension when an id is set", () => {
    const allowed = originChecker({ port: 8790, extensionId: "abcdefghijklmnopabcdefghijklmnop" });
    expect(allowed(ext)).toBe(true);
    expect(allowed("chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba")).toBe(false);
  });
});

describe("loadAppSettings", () => {
  it("returns defaults when nothing is stored", () => {
    expect(loadAppSettings(new Repository(openDatabase(":memory:")))).toEqual(DEFAULT_APP_SETTINGS);
  });

  it("merges stored values over defaults", () => {
    const repo = new Repository(openDatabase(":memory:"));
    repo.setSetting("app", { captureIntervalSec: 45, providerDailyCaps: { audd: 100 } });
    expect(loadAppSettings(repo)).toMatchObject({ captureIntervalSec: 45, minConfirmations: 2, providerDailyCaps: { audd: 100 } });
  });

  it("falls back to defaults for invalid stored values", () => {
    const repo = new Repository(openDatabase(":memory:"));
    repo.setSetting("app", { captureIntervalSec: -5 });
    expect(loadAppSettings(repo)).toEqual(DEFAULT_APP_SETTINGS);
  });
});
