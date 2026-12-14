import { describe, expect, it } from "vitest";
import { parseProviderConfig, serializeProviderConfig } from "../../../src/app/providers/config.js";

describe("parseProviderConfig", () => {
  it("parses packages and the active provider", () => {
    const r = parseProviderConfig('{"providers": ["@stream-scrobbler/provider-audd", "some-provider"], "active": "audd"}');
    expect(r).toEqual({ ok: true, config: { providers: ["@stream-scrobbler/provider-audd", "some-provider"], active: "audd" } });
  });

  it("defaults active to null", () => {
    expect(parseProviderConfig('{"providers": []}')).toEqual({ ok: true, config: { providers: [], active: null } });
  });

  it.each([
    ["invalid JSON", "{providers:"],
    ["providers missing", "{}"],
    ["not a package name", '{"providers": ["../evil/path"]}'],
    ["absolute path", '{"providers": ["/tmp/x"]}'],
    ["URL", '{"providers": ["https://example.com/p.js"]}'],
    ["duplicate package", '{"providers": ["a", "a"]}'],
    ["unknown key", '{"providers": [], "autoInstall": true}'],
  ])("rejects %s with a readable error", (_n, text) => {
    const r = parseProviderConfig(text);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.length).toBeGreaterThan(0);
  });

  it("round-trips through serializeProviderConfig", () => {
    const config = { providers: ["a", "@scope/b"], active: "b" };
    expect(parseProviderConfig(serializeProviderConfig(config))).toEqual({ ok: true, config });
  });
});
