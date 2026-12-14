import { describe, expect, it } from "vitest";
import type { SettingField } from "@stream-scrobbler/provider-api";
import { applySettingsUpdate, describeSettings, envKey, resolveSettings } from "../../../src/app/providers/settings.js";

const fields: SettingField[] = [
  { key: "apiToken", label: "API token", required: true, type: "secret" },
  { key: "region", label: "Region", required: false, type: "select", options: [{ value: "eu", label: "EU" }, { value: "us", label: "US" }], default: "eu" },
  { key: "maxResults", label: "Max", required: false, type: "number", min: 1, max: 10, default: 3 },
  { key: "verbose", label: "Verbose", required: false, type: "boolean", default: false },
  { key: "label", label: "Label", required: false, type: "string" },
];

describe("envKey", () => {
  it("builds SCROBBLER_PROVIDER_<ID>_<KEY> in upper snake case", () => {
    expect(envKey("audd", "apiToken")).toBe("SCROBBLER_PROVIDER_AUDD_API_TOKEN");
    expect(envKey("my-provider", "maxResults")).toBe("SCROBBLER_PROVIDER_MY_PROVIDER_MAX_RESULTS");
  });
});

describe("resolveSettings", () => {
  it("applies defaults and stored values", () => {
    expect(resolveSettings("p", fields, { apiToken: "t", maxResults: 5 }, {})).toEqual({
      ok: true,
      values: { apiToken: "t", region: "eu", maxResults: 5, verbose: false },
    });
  });

  it("lets environment variables override stored values, coercing their types", () => {
    const env = {
      SCROBBLER_PROVIDER_P_API_TOKEN: "from-env",
      SCROBBLER_PROVIDER_P_MAX_RESULTS: "7",
      SCROBBLER_PROVIDER_P_VERBOSE: "true",
    };
    const r = resolveSettings("p", fields, { apiToken: "stored" }, env);
    expect(r).toEqual({ ok: true, values: { apiToken: "from-env", region: "eu", maxResults: 7, verbose: true } });
  });

  it("reports missing required settings", () => {
    const r = resolveSettings("p", fields, {}, {});
    expect(r).toEqual({ ok: false, problems: [{ key: "apiToken", message: "required" }] });
  });

  it("reports stored or env values that no longer fit the declaration", () => {
    const r = resolveSettings("p", fields, { apiToken: "t", region: "asia" }, { SCROBBLER_PROVIDER_P_MAX_RESULTS: "lots" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.map((p) => p.key).sort()).toEqual(["maxResults", "region"]);
  });
});

describe("applySettingsUpdate", () => {
  it("validates and merges a user update", () => {
    const r = applySettingsUpdate(fields, { apiToken: "old" }, { region: "us", maxResults: 2 });
    expect(r).toEqual({ ok: true, stored: { apiToken: "old", region: "us", maxResults: 2 } });
  });

  it("keeps an existing secret when the update leaves it empty", () => {
    expect(applySettingsUpdate(fields, { apiToken: "old" }, { apiToken: "" })).toEqual({ ok: true, stored: { apiToken: "old" } });
  });

  it("replaces a secret with a new value, and clears values set to null", () => {
    expect(applySettingsUpdate(fields, { apiToken: "old", region: "us" }, { apiToken: "new", region: null })).toEqual({
      ok: true,
      stored: { apiToken: "new" },
    });
  });

  it.each([
    ["unknown key", { colour: "red" }, "colour"],
    ["wrong type", { maxResults: "5" }, "maxResults"],
    ["below min", { maxResults: 0 }, "maxResults"],
    ["not an option", { region: "mars" }, "region"],
    ["boolean as string", { verbose: "yes" }, "verbose"],
  ])("rejects %s", (_n, input, key) => {
    const r = applySettingsUpdate(fields, {}, input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.map((p) => p.key)).toContain(key);
  });
});

describe("describeSettings", () => {
  it("never reveals secrets, and says where each value comes from", () => {
    const d = describeSettings("p", fields, { apiToken: "secret-value", region: "us" }, { SCROBBLER_PROVIDER_P_MAX_RESULTS: "9" });
    expect(d.apiToken).toEqual({ isSet: true, source: "stored" });
    expect(JSON.stringify(d)).not.toContain("secret-value");
    expect(d.region).toEqual({ isSet: true, source: "stored", value: "us" });
    expect(d.maxResults).toEqual({ isSet: true, source: "env", value: 9 });
    expect(d.verbose).toEqual({ isSet: true, source: "default", value: false });
    expect(d.label).toEqual({ isSet: false, source: "unset" });
  });
});
