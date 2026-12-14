import { describe, expect, it } from "vitest";
import { openDatabase } from "../../src/app/db/database.js";
import { Repository } from "../../src/app/db/repository.js";
import { DEFAULT_APP_SETTINGS, DEFAULT_PER_REQUEST_DAILY_CAP, dailyCapFor, loadAppSettings } from "../../src/app/app-settings.js";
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

describe("dailyCapFor", () => {
  it("uses the user's cap when set, including 0", () => {
    expect(dailyCapFor({ ...DEFAULT_APP_SETTINGS, providerDailyCaps: { audd: 500 } }, "audd", "per-request")).toBe(500);
    expect(dailyCapFor({ ...DEFAULT_APP_SETTINGS, providerDailyCaps: { audd: 0 } }, "audd", "per-request")).toBe(0);
  });
  it("defaults to a conservative cap for providers that bill per request", () => {
    expect(dailyCapFor(DEFAULT_APP_SETTINGS, "audd", "per-request")).toBe(DEFAULT_PER_REQUEST_DAILY_CAP);
    expect(DEFAULT_PER_REQUEST_DAILY_CAP).toBe(100);
  });
  it("has no default cap for free or quota providers", () => {
    expect(dailyCapFor(DEFAULT_APP_SETTINGS, "x", "free")).toBeUndefined();
    expect(dailyCapFor(DEFAULT_APP_SETTINGS, "x", "quota")).toBeUndefined();
    expect(dailyCapFor(DEFAULT_APP_SETTINGS, "x", undefined)).toBeUndefined();
  });
});

describe("Firefox extensions", () => {
  const ff = "moz-extension://0b7e7a6c-3d1f-4e2a-9c55-1f2e3d4c5b6a";
  it("allows any Firefox extension origin when no id is configured", () => {
    const allowed = originChecker({ port: 8790, extensionId: undefined });
    expect(allowed(ff)).toBe(true);
    expect(allowed("moz-extension://not-a-uuid")).toBe(false);
  });
  it("accepts a Firefox internal UUID as the configured id, case-insensitively", () => {
    const c = loadConfig({ SCROBBLER_EXTENSION_ID: "0B7E7A6C-3D1F-4E2A-9C55-1F2E3D4C5B6A" });
    const allowed = originChecker({ port: 8790, extensionId: c.extensionId });
    expect(allowed(ff)).toBe(true);
    expect(allowed("moz-extension://11111111-2222-3333-4444-555555555555")).toBe(false);
    expect(allowed("chrome-extension://abcdefghijklmnopabcdefghijklmnop")).toBe(false);
  });
});
