import { describe, expect, it } from "vitest";
import { BUILT_IN_PROVIDERS, parseProviderConfig, providersToLoad, serializeProviderConfig } from "../../../src/app/providers/config.js";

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

describe("available providers (installable from the page)", () => {
  it("parses local sources with an optional name and description", () => {
    const text = JSON.stringify({
      providers: [],
      available: [{ package: "scrobbler-provider-x", source: "../provider-x", name: "X", description: "Free, unofficial" }],
    });
    expect(parseProviderConfig(text)).toEqual({
      ok: true,
      config: { providers: [], active: null, available: [{ package: "scrobbler-provider-x", source: "../provider-x", name: "X", description: "Free, unofficial" }] },
    });
  });

  it.each([
    ["a URL source", { package: "p", source: "https://example.com/p.tgz" }],
    ["a git source", { package: "p", source: "git+ssh://host/p.git" }],
    ["an npm spec source", { package: "p", source: "p@1.0.0" }],
    ["a bad package name", { package: "../p", source: "/abs/p" }],
    ["an unknown key", { package: "p", source: "/abs/p", postinstall: "x" }],
  ])("rejects %s (only local folders can be installed)", (_n, entry) => {
    expect(parseProviderConfig(JSON.stringify({ providers: [], available: [entry] })).ok).toBe(false);
  });

  it("round-trips the available list", () => {
    const config = { providers: ["a"], active: null, available: [{ package: "p", source: "/abs/p" }] };
    expect(parseProviderConfig(serializeProviderConfig(config))).toEqual({ ok: true, config });
  });
});

describe("providersToLoad", () => {
  it("always loads the built-in providers first, then the listed ones, without duplicates", () => {
    expect(providersToLoad({ providers: ["x", "@stream-scrobbler/provider-audd"], active: null })).toEqual(["@stream-scrobbler/provider-audd", "x"]);
    expect(providersToLoad({ providers: [], active: null })).toEqual(BUILT_IN_PROVIDERS);
  });
});
