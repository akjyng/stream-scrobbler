/**
 * The provider settings form, generated from a provider's declared `SettingField`s (SPEC §8).
 * Pure: no DOM. Secrets are write-only: the form never holds their values, a blank secret
 * keeps the stored one, and fields set by environment variables are shown but not editable.
 */
import type { SettingField, SettingValue } from "@stream-scrobbler/provider-api";

export interface SettingState {
  readonly isSet: boolean;
  readonly source: "env" | "stored" | "default" | "unset";
  readonly value?: SettingValue;
}

export type FormValue = string | boolean;

export interface FormControl {
  readonly key: string;
  readonly label: string;
  readonly description?: string;
  readonly required: boolean;
  readonly type: SettingField["type"];
  /** Initial value: text for inputs, boolean for checkboxes, "" for secrets. */
  readonly value: FormValue;
  readonly options?: readonly { readonly value: string; readonly label: string }[];
  readonly min?: number;
  readonly max?: number;
  readonly secretSet?: boolean;
  readonly envLocked: boolean;
}

export function toFormModel(fields: readonly SettingField[], states: Readonly<Record<string, SettingState>>): FormControl[] {
  return fields.map((f) => {
    const s = states[f.key];
    const base = {
      key: f.key,
      label: f.label,
      ...(f.description !== undefined && { description: f.description }),
      required: f.required,
      type: f.type,
      envLocked: s?.source === "env",
    };
    switch (f.type) {
      case "secret":
        return { ...base, value: "", secretSet: s?.isSet ?? false };
      case "string":
        return { ...base, value: String(s?.value ?? f.default ?? "") };
      case "number":
        return {
          ...base,
          value: String(s?.value ?? f.default ?? ""),
          ...(f.min !== undefined && { min: f.min }),
          ...(f.max !== undefined && { max: f.max }),
        };
      case "boolean":
        return { ...base, value: typeof s?.value === "boolean" ? s.value : (f.default ?? false) };
      case "select":
        return { ...base, value: String(s?.value ?? f.default ?? f.options[0]?.value ?? ""), options: f.options };
    }
  });
}

function asText(v: FormValue | undefined): string {
  return typeof v === "string" ? v.trim() : "";
}

/** Error message per field key; empty when the form is valid. */
export function formErrors(model: readonly FormControl[], values: Readonly<Record<string, FormValue>>): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const c of model) {
    if (c.envLocked) continue;
    const v = values[c.key];
    const text = asText(v);
    if (c.type === "boolean") continue;
    if (text === "") {
      if (c.required && !(c.type === "secret" && c.secretSet === true)) errors[c.key] = "required";
      continue;
    }
    if (c.type === "number") {
      const n = Number(text);
      if (!Number.isFinite(n)) errors[c.key] = "must be a number";
      else if (c.min !== undefined && n < c.min) errors[c.key] = `must be at least ${String(c.min)}`;
      else if (c.max !== undefined && n > c.max) errors[c.key] = `must be at most ${String(c.max)}`;
    } else if (c.type === "select" && !(c.options ?? []).some((o) => o.value === text)) {
      errors[c.key] = "choose one of the options";
    }
  }
  return errors;
}

/** The settings update to send: changed fields only; `null` clears a field. Assumes no errors. */
export function formUpdate(model: readonly FormControl[], values: Readonly<Record<string, FormValue>>): Record<string, SettingValue | null> {
  const update: Record<string, SettingValue | null> = {};
  for (const c of model) {
    if (c.envLocked) continue;
    const v = values[c.key];
    if (c.type === "boolean") {
      if (typeof v === "boolean" && v !== c.value) update[c.key] = v;
      continue;
    }
    const text = asText(v);
    if (c.type === "secret") {
      if (text !== "") update[c.key] = text;
      continue;
    }
    if (text === asText(c.value)) continue;
    update[c.key] = text === "" ? null : c.type === "number" ? Number(text) : text;
  }
  return update;
}
