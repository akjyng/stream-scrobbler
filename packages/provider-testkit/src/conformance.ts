import {
  PROVIDER_API_VERSION,
  validateManifest,
  validateResult,
  type ProviderInstance,
  type RecognitionProvider,
  type SettingField,
  type SettingValue,
  type ValidationProblem,
} from "@stream-scrobbler/provider-api";
import { clipFor } from "./audio.js";

export interface ConformanceOptions {
  /** Settings passed to `create`. Missing required settings get placeholder values. */
  readonly settings?: Readonly<Record<string, SettingValue>>;
  /**
   * The `fetch` given to the provider. Defaults to one that always fails, so conformance
   * runs never touch the network: providers that call out should be given a mock that
   * answers like their service does for silence.
   */
  readonly fetch?: typeof fetch;
  /** How long each step may take before it counts as hanging. Default 2000 ms. */
  readonly timeoutMs?: number;
}

type Settled<T> = { status: "ok"; value: T } | { status: "rejected"; error: unknown } | { status: "timeout" };

async function within<T>(promise: Promise<T>, ms: number): Promise<Settled<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Settled<T>>((resolve) => {
    timer = setTimeout(() => { resolve({ status: "timeout" }); }, ms);
  });
  try {
    return await Promise.race([
      promise.then(
        (value): Settled<T> => ({ status: "ok", value }),
        (error: unknown): Settled<T> => ({ status: "rejected", error }),
      ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const offlineFetch: typeof fetch = () =>
  Promise.reject(new TypeError("fetch failed: no network during conformance checks (pass a mock fetch)"));

function placeholder(field: SettingField): SettingValue | undefined {
  if (field.type !== "secret" && field.default !== undefined) return field.default;
  if (!field.required) return undefined;
  switch (field.type) {
    case "secret":
    case "string":
      return `test-${field.key}`;
    case "number":
      return field.min ?? 1;
    case "boolean":
      return false;
    case "select":
      return field.options[0]?.value;
  }
}

function settingsFor(fields: readonly SettingField[], given: Readonly<Record<string, SettingValue>> = {}) {
  const out: Record<string, SettingValue> = {};
  for (const field of fields) {
    const value = given[field.key] ?? placeholder(field);
    if (value !== undefined) out[field.key] = value;
  }
  return out;
}

/**
 * Check that a provider follows the contract. Returns the problems found (empty = conformant).
 *
 * Checks: the manifest is valid and targets this API version; `create` succeeds; recognising
 * silence resolves (never rejects or hangs) with a valid result that is not a match;
 * an aborted call settles promptly; `dispose`, if present, resolves.
 */
export async function checkConformance(
  provider: RecognitionProvider,
  options: ConformanceOptions = {},
): Promise<ValidationProblem[]> {
  const ms = options.timeoutMs ?? 2000;
  const problems: ValidationProblem[] = [];
  const add = (path: string, message: string) => problems.push({ path, message });

  for (const p of validateManifest(provider.manifest)) {
    add(p.path === "manifest" ? "manifest" : `manifest.${p.path}`, p.message);
  }
  if (problems.length === 0 && provider.manifest.apiVersion !== PROVIDER_API_VERSION) {
    add(
      "manifest.apiVersion",
      `built for API version ${String(provider.manifest.apiVersion)}; this test kit checks version ${String(PROVIDER_API_VERSION)}`,
    );
  }
  if (problems.length > 0) return problems;

  const created = await within(
    provider.create({
      settings: settingsFor(provider.manifest.settings, options.settings),
      fetch: options.fetch ?? offlineFetch,
      log: () => undefined,
    }),
    ms,
  );
  if (created.status !== "ok") {
    add("create", created.status === "timeout" ? `did not settle within ${String(ms)} ms` : `rejected: ${describeError(created.error)}`);
    return problems;
  }
  const instance: ProviderInstance = created.value;

  const ac = new AbortController();
  const silent = await within(instance.recognise(clipFor(provider.manifest.audio, "silence"), { signal: ac.signal }), ms);
  if (silent.status === "timeout") {
    ac.abort(new Error("conformance timeout"));
    add("recognise", `did not settle within ${String(ms)} ms`);
  } else if (silent.status === "rejected") {
    add("recognise", `must return an error result instead of throwing; threw: ${describeError(silent.error)}`);
  } else {
    for (const p of validateResult(silent.value)) add(`recognise.result.${p.path}`, p.message);
    if (silent.value.kind === "match") add("recognise.silence", "silence must not be recognised as a song");
  }

  const aborted = new AbortController();
  aborted.abort(new Error("aborted by conformance check"));
  const onAbort = await within(instance.recognise(clipFor(provider.manifest.audio, "silence"), { signal: aborted.signal }), ms);
  if (onAbort.status === "timeout") add("abort", `ignored an aborted signal for ${String(ms)} ms`);

  if (instance.dispose) {
    const disposed = await within(instance.dispose(), ms);
    if (disposed.status !== "ok") add("dispose", disposed.status === "timeout" ? "did not settle" : `rejected: ${describeError(disposed.error)}`);
  }
  return problems;
}
