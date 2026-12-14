/**
 * Provider settings: validation against the provider's declared fields, environment-variable
 * overrides, user updates, and a secret-free description for the UI.
 *
 * Precedence: environment variable > stored value > declared default.
 */
import type { SettingField, SettingValue } from "@stream-scrobbler/provider-api";

export interface SettingProblem {
  readonly key: string;
  readonly message: string;
}

export type Env = Readonly<Record<string, string | undefined>>;
export type StoredSettings = Readonly<Record<string, SettingValue>>;

export interface SettingDescription {
  readonly isSet: boolean;
  readonly source: "env" | "stored" | "default" | "unset";
  /** Omitted for secrets: they are never sent back to the UI. */
  readonly value?: SettingValue;
}

function snake(s: string): string {
  return s
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/-/g, "_")
    .toUpperCase();
}

/** Environment variable that overrides `key` for provider `providerId`. */
export function envKey(providerId: string, key: string): string {
  return `SCROBBLER_PROVIDER_${snake(providerId)}_${snake(key)}`;
}

/** Problem with `value` for `field`, or null if it fits the declaration. */
function checkValue(field: SettingField, value: unknown): string | null {
  switch (field.type) {
    case "secret":
    case "string":
      return typeof value === "string" ? null : "must be text";
    case "boolean":
      return typeof value === "boolean" ? null : "must be true or false";
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) return "must be a number";
      if (field.min !== undefined && value < field.min) return `must be at least ${String(field.min)}`;
      if (field.max !== undefined && value > field.max) return `must be at most ${String(field.max)}`;
      return null;
    case "select":
      return field.options.some((o) => o.value === value)
        ? null
        : `must be one of ${field.options.map((o) => o.value).join(", ")}`;
  }
}

/** Environment values are strings; convert them to the field's type where unambiguous. */
function coerceEnv(field: SettingField, raw: string): unknown {
  if (field.type === "number") return raw.trim() === "" ? raw : Number(raw);
  if (field.type === "boolean") {
    const v = raw.trim().toLowerCase();
    if (v === "true" || v === "1") return true;
    if (v === "false" || v === "0") return false;
    return raw;
  }
  return raw;
}

function lookup(providerId: string, field: SettingField, stored: StoredSettings, env: Env) {
  const raw = env[envKey(providerId, field.key)];
  if (raw !== undefined) return { source: "env" as const, value: coerceEnv(field, raw) };
  if (field.key in stored) return { source: "stored" as const, value: stored[field.key] as unknown };
  if (field.type !== "secret" && field.default !== undefined) return { source: "default" as const, value: field.default as unknown };
  return { source: "unset" as const, value: undefined };
}

/** The settings a provider instance is created with, or why they are incomplete or invalid. */
export function resolveSettings(
  providerId: string,
  fields: readonly SettingField[],
  stored: StoredSettings,
  env: Env,
): { ok: true; values: Record<string, SettingValue> } | { ok: false; problems: SettingProblem[] } {
  const values: Record<string, SettingValue> = {};
  const problems: SettingProblem[] = [];
  for (const field of fields) {
    const { source, value } = lookup(providerId, field, stored, env);
    if (source === "unset") {
      if (field.required) problems.push({ key: field.key, message: "required" });
      continue;
    }
    const problem = checkValue(field, value);
    if (problem) problems.push({ key: field.key, message: `${problem} (from ${source === "env" ? envKey(providerId, field.key) : "saved settings"})` });
    else values[field.key] = value as SettingValue;
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, values };
}

/**
 * Apply a settings update from the UI. `null` clears a value; an empty string for a secret
 * keeps the existing secret (the UI never has it to send back). Unknown keys are rejected.
 */
export function applySettingsUpdate(
  fields: readonly SettingField[],
  stored: StoredSettings,
  input: Readonly<Record<string, unknown>>,
): { ok: true; stored: Record<string, SettingValue> } | { ok: false; problems: SettingProblem[] } {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const next: Record<string, SettingValue> = { ...stored };
  const problems: SettingProblem[] = [];
  for (const [key, value] of Object.entries(input)) {
    const field = byKey.get(key);
    if (!field) {
      problems.push({ key, message: "is not a setting of this provider" });
      continue;
    }
    if (value === null || (value === "" && field.type !== "secret")) {
      Reflect.deleteProperty(next, key);
      continue;
    }
    if (value === "" && field.type === "secret") continue;
    const problem = checkValue(field, value);
    if (problem) problems.push({ key, message: problem });
    else next[key] = value as SettingValue;
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, stored: next };
}

/** Per-field status for the UI. Secret values are never included. */
export function describeSettings(
  providerId: string,
  fields: readonly SettingField[],
  stored: StoredSettings,
  env: Env,
): Record<string, SettingDescription> {
  const out: Record<string, SettingDescription> = {};
  for (const field of fields) {
    const { source, value } = lookup(providerId, field, stored, env);
    const isSet = source !== "unset";
    out[field.key] =
      field.type === "secret" || !isSet || checkValue(field, value) !== null
        ? { isSet, source }
        : { isSet, source, value: value as SettingValue };
  }
  return out;
}
