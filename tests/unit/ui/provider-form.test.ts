import { describe, expect, it } from "vitest";
import type { SettingField } from "@stream-scrobbler/provider-api";
import { formErrors, formUpdate, toFormModel } from "../../../src/ui/lib/provider-form.js";

const fields: SettingField[] = [
  { key: "apiToken", label: "API token", required: true, type: "secret" },
  { key: "region", label: "Region", required: false, type: "string", default: "us" },
  { key: "clip", label: "Clip length", required: false, type: "number", min: 3, max: 12, default: 8 },
  { key: "fast", label: "Fast mode", required: false, type: "boolean" },
  { key: "quality", label: "Quality", required: true, type: "select", options: [{ value: "lo", label: "Low" }, { value: "hi", label: "High" }], default: "lo" },
];

describe("toFormModel", () => {
  it("builds one control per field with current values, never secret values", () => {
    const model = toFormModel(fields, {
      apiToken: { isSet: true, source: "stored" },
      region: { isSet: true, source: "stored", value: "eu" },
      clip: { isSet: true, source: "default", value: 8 },
      fast: { isSet: false, source: "unset" },
      quality: { isSet: true, source: "env", value: "hi" },
    });
    expect(model.map((c) => [c.key, c.type, c.value])).toEqual([
      ["apiToken", "secret", ""], ["region", "string", "eu"], ["clip", "number", "8"], ["fast", "boolean", false], ["quality", "select", "hi"],
    ]);
    expect(model[0]).toMatchObject({ secretSet: true, envLocked: false });
    expect(model[2]).toMatchObject({ min: 3, max: 12 });
    expect(model[4]).toMatchObject({ envLocked: true, options: [{ value: "lo", label: "Low" }, { value: "hi", label: "High" }] });
  });

  it("falls back to defaults, then empty", () => {
    const model = toFormModel(fields, {});
    expect(model.map((c) => c.value)).toEqual(["", "us", "8", false, "lo"]);
    expect(model[0]?.secretSet).toBe(false);
  });
});

describe("formErrors / formUpdate", () => {
  const initial = toFormModel(fields, { apiToken: { isSet: true, source: "stored" } });
  const values = (changes: Record<string, string | boolean>) => ({ ...Object.fromEntries(initial.map((c) => [c.key, c.value])), ...changes });

  it("sends only changed values, typed", () => {
    expect(formErrors(initial, values({ clip: "10", fast: true }))).toEqual({});
    expect(formUpdate(initial, values({ clip: "10", fast: true }))).toEqual({ clip: 10, fast: true });
  });

  it("keeps a secret that was left blank, and sends a new one", () => {
    expect(formUpdate(initial, values({}))).toEqual({});
    expect(formUpdate(initial, values({ apiToken: " new-token " }))).toEqual({ apiToken: "new-token" });
  });

  it("clears an optional field emptied by the user (back to its default)", () => {
    expect(formUpdate(initial, values({ region: "" }))).toEqual({ region: null });
  });

  it("validates required, number format and range, and options", () => {
    const empty = toFormModel(fields, {});
    expect(formErrors(empty, { ...Object.fromEntries(empty.map((c) => [c.key, c.value])), clip: "abc", quality: "zzz" })).toEqual({
      apiToken: "required", clip: "must be a number", quality: "choose one of the options",
    });
    expect(formErrors(initial, values({ clip: "2" }))).toEqual({ clip: "must be at least 3" });
    expect(formErrors(initial, values({ clip: "13" }))).toEqual({ clip: "must be at most 12" });
  });

  it("never sends fields set by the environment", () => {
    const locked = toFormModel(fields, { region: { isSet: true, source: "env", value: "eu" } });
    expect(formUpdate(locked, { ...Object.fromEntries(locked.map((c) => [c.key, c.value])), region: "ca" })).toEqual({});
  });
});
