/**
 * Dependency-free validators for provider manifests and recognition results.
 *
 * The host runs these on every loaded provider and every result, because providers are
 * separately developed code. Providers and the conformance test kit use the same functions,
 * so there is one definition of "valid".
 */

/** One problem found by a validator: where (a dotted path) and what. */
export interface ValidationProblem {
  readonly path: string;
  readonly message: string;
}

type Obj = Record<string, unknown>;

const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
// Semantic Versioning 2.0.0, without build metadata restrictions beyond the basics.
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SETTING_TYPES = new Set(["secret", "string", "number", "boolean", "select"]);
const BILLING = new Set(["free", "quota", "per-request"]);
const ERROR_REASONS = new Set(["rate-limited", "quota", "auth", "unavailable", "bad-input", "transient"]);
const MIN_SAMPLE_RATE = 8000;
const MAX_SAMPLE_RATE = 192000;

function isObj(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}
function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

class Collector {
  readonly problems: ValidationProblem[] = [];
  add(path: string, message: string): void {
    this.problems.push({ path, message });
  }
}

/** Validate a provider manifest. Returns an empty array when it is valid. */
export function validateManifest(manifest: unknown): ValidationProblem[] {
  const c = new Collector();
  if (!isObj(manifest)) {
    c.add("manifest", "must be an object");
    return c.problems;
  }
  const m = manifest;

  if (typeof m.id !== "string" || !ID_PATTERN.test(m.id)) {
    c.add("id", "must be lowercase letters, digits and hyphens, starting with a letter or digit");
  }
  if (!isNonEmptyString(m.name)) c.add("name", "must be a non-empty string");
  if (typeof m.version !== "string" || !SEMVER_PATTERN.test(m.version)) {
    c.add("version", "must be a semver version such as 1.2.3");
  }
  if (!Number.isInteger(m.apiVersion) || (m.apiVersion as number) < 1) {
    c.add("apiVersion", "must be a positive integer");
  }
  if (!isNonEmptyString(m.description)) c.add("description", "must be a non-empty string");
  if (m.homepage !== undefined && typeof m.homepage !== "string") c.add("homepage", "must be a string");
  if (typeof m.official !== "boolean") c.add("official", "must be a boolean");

  validateAudio(m.audio, c);
  validateLimits(m.limits, c);
  validateSettings(m.settings, c);

  if (!isObj(m.capabilities)) {
    c.add("capabilities", "must be an object");
  } else {
    for (const key of ["songOffset", "duration"] as const) {
      if (typeof m.capabilities[key] !== "boolean") c.add(`capabilities.${key}`, "must be a boolean");
    }
  }
  return c.problems;
}

function validateAudio(audio: unknown, c: Collector): void {
  if (!isObj(audio)) {
    c.add("audio", "must be an object");
    return;
  }
  const rate = audio.sampleRate;
  if (!Number.isInteger(rate) || (rate as number) < MIN_SAMPLE_RATE || (rate as number) > MAX_SAMPLE_RATE) {
    c.add("audio.sampleRate", `must be an integer between ${String(MIN_SAMPLE_RATE)} and ${String(MAX_SAMPLE_RATE)}`);
  }
  if (audio.channels !== 1 && audio.channels !== 2) c.add("audio.channels", "must be 1 or 2");

  const len = audio.clipLengthSec;
  if (!isObj(len) || !isFiniteNumber(len.min) || !isFiniteNumber(len.max) || !isFiniteNumber(len.default)) {
    c.add("audio.clipLengthSec", "must have numeric min, max and default");
    return;
  }
  if (len.min <= 0 || len.min > len.max) {
    c.add("audio.clipLengthSec", "min must be positive and not greater than max");
  } else if (len.default < len.min || len.default > len.max) {
    c.add("audio.clipLengthSec.default", "must be between min and max");
  }
}

function validateLimits(limits: unknown, c: Collector): void {
  if (!isObj(limits)) {
    c.add("limits", "must be an object");
    return;
  }
  if (!isFiniteNumber(limits.minIntervalSec) || limits.minIntervalSec < 0) {
    c.add("limits.minIntervalSec", "must be a number >= 0");
  }
  for (const key of ["maxPerHour", "maxPerDay"] as const) {
    const v = limits[key];
    if (v !== undefined && (!Number.isInteger(v) || (v as number) < 1)) {
      c.add(`limits.${key}`, "must be a positive integer when present");
    }
  }
  if (typeof limits.billing !== "string" || !BILLING.has(limits.billing)) {
    c.add("limits.billing", `must be one of ${[...BILLING].join(", ")}`);
  }
}

function validateSettings(settings: unknown, c: Collector): void {
  if (!Array.isArray(settings)) {
    c.add("settings", "must be an array");
    return;
  }
  const seen = new Set<string>();
  settings.forEach((field: unknown, i) => {
    const p = `settings[${String(i)}]`;
    if (!isObj(field)) {
      c.add(p, "must be an object");
      return;
    }
    if (typeof field.key !== "string" || !/^[A-Za-z][A-Za-z0-9_]*$/.test(field.key)) {
      c.add(`${p}.key`, "must be an identifier (letters, digits, underscore)");
    } else if (seen.has(field.key)) {
      c.add(`${p}.key`, `duplicate key "${field.key}"`);
    } else {
      seen.add(field.key);
    }
    if (!isNonEmptyString(field.label)) c.add(`${p}.label`, "must be a non-empty string");
    if (field.description !== undefined && typeof field.description !== "string") {
      c.add(`${p}.description`, "must be a string");
    }
    if (typeof field.required !== "boolean") c.add(`${p}.required`, "must be a boolean");
    if (typeof field.type !== "string" || !SETTING_TYPES.has(field.type)) {
      c.add(`${p}.type`, `must be one of ${[...SETTING_TYPES].join(", ")}`);
      return;
    }
    validateFieldDefault(field, p, c);
  });
}

function validateFieldDefault(field: Obj, p: string, c: Collector): void {
  const d = field.default;
  switch (field.type) {
    case "secret":
      if (d !== undefined) c.add(`${p}.default`, "secrets cannot have a default");
      return;
    case "string":
      if (d !== undefined && typeof d !== "string") c.add(`${p}.default`, "must be a string");
      return;
    case "boolean":
      if (d !== undefined && typeof d !== "boolean") c.add(`${p}.default`, "must be a boolean");
      return;
    case "number": {
      const { min, max } = field;
      if (min !== undefined && !isFiniteNumber(min)) c.add(`${p}.min`, "must be a number");
      if (max !== undefined && !isFiniteNumber(max)) c.add(`${p}.max`, "must be a number");
      if (isFiniteNumber(min) && isFiniteNumber(max) && min > max) c.add(`${p}.min`, "must not exceed max");
      if (d === undefined) return;
      if (!isFiniteNumber(d)) c.add(`${p}.default`, "must be a number");
      else if ((isFiniteNumber(min) && d < min) || (isFiniteNumber(max) && d > max)) {
        c.add(`${p}.default`, "must be within min and max");
      }
      return;
    }
    case "select": {
      const options = field.options;
      if (!Array.isArray(options) || options.length === 0) {
        c.add(`${p}.options`, "must be a non-empty array");
        return;
      }
      const values = new Set<unknown>();
      options.forEach((o: unknown, j) => {
        if (!isObj(o) || typeof o.value !== "string" || !isNonEmptyString(o.label)) {
          c.add(`${p}.options[${String(j)}]`, "must have a string value and a non-empty label");
        } else {
          values.add(o.value);
        }
      });
      if (d !== undefined && !values.has(d)) c.add(`${p}.default`, "must be one of the option values");
      return;
    }
  }
}

/** Validate a recognition result returned by a provider. Returns an empty array when valid. */
export function validateResult(result: unknown): ValidationProblem[] {
  const c = new Collector();
  if (!isObj(result)) {
    c.add("result", "must be an object");
    return c.problems;
  }
  switch (result.kind) {
    case "no-match":
      break;
    case "match":
      validateTrack(result.track, c);
      break;
    case "error":
      if (typeof result.reason !== "string" || !ERROR_REASONS.has(result.reason)) {
        c.add("reason", `must be one of ${[...ERROR_REASONS].join(", ")}`);
      }
      if (typeof result.message !== "string") c.add("message", "must be a string");
      if (
        result.retryAfterSec !== undefined &&
        (!isFiniteNumber(result.retryAfterSec) || result.retryAfterSec < 0)
      ) {
        c.add("retryAfterSec", "must be a number >= 0 when present");
      }
      break;
    default:
      c.add("kind", 'must be "match", "no-match" or "error"');
  }
  return c.problems;
}

function validateTrack(track: unknown, c: Collector): void {
  if (!isObj(track)) {
    c.add("track", "must be an object");
    return;
  }
  if (!isNonEmptyString(track.artist)) c.add("track.artist", "must be a non-empty string");
  if (!isNonEmptyString(track.title)) c.add("track.title", "must be a non-empty string");
  for (const key of ["album", "providerTrackId", "isrc", "artworkUrl"] as const) {
    if (track[key] !== undefined && typeof track[key] !== "string") c.add(`track.${key}`, "must be a string");
  }
  if (track.releaseYear !== undefined && !Number.isInteger(track.releaseYear)) {
    c.add("track.releaseYear", "must be an integer");
  }
  if (track.songOffsetSec !== undefined && (!isFiniteNumber(track.songOffsetSec) || track.songOffsetSec < 0)) {
    c.add("track.songOffsetSec", "must be a finite number >= 0");
  }
  if (track.durationSec !== undefined && (!isFiniteNumber(track.durationSec) || track.durationSec <= 0)) {
    c.add("track.durationSec", "must be a finite number > 0");
  }
  if (track.links !== undefined) {
    if (!Array.isArray(track.links)) {
      c.add("track.links", "must be an array");
    } else {
      track.links.forEach((l: unknown, i) => {
        if (!isObj(l) || typeof l.url !== "string") c.add(`track.links[${String(i)}].url`, "must be a string");
        else if (typeof l.label !== "string") c.add(`track.links[${String(i)}].label`, "must be a string");
      });
    }
  }
  if (track.notes !== undefined && (!Array.isArray(track.notes) || !track.notes.every((n) => typeof n === "string"))) {
    c.add("track.notes", "must be an array of strings");
  }
}
