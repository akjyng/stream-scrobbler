/**
 * Loads recognition provider packages listed in `providers.json`.
 *
 * Resolution order for each package name:
 * 1. the user's provider directory (`<providerDir>/node_modules/<name>`), resolved by reading
 *    the package's `exports`/`main` ourselves, because Node can't resolve a bare specifier
 *    relative to an arbitrary directory without an experimental flag;
 * 2. the app's own dependencies (bundled providers such as the AudD and fake providers).
 *
 * Every failure is isolated: a provider that can't be found, throws on import, has an invalid
 * manifest, targets an unsupported API version or duplicates an id is reported as failed and
 * the others still load. Providers run in-process and are trusted code (see SPEC §3.4).
 */
import { readFile, realpath } from "node:fs/promises";
import { join, relative, isAbsolute, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { validateManifest, type RecognitionProvider } from "@stream-scrobbler/provider-api";

/** Provider API versions this app can host. */
export const SUPPORTED_API_VERSIONS: readonly number[] = [1];

export type LoadedProvider =
  | {
      readonly status: "loaded";
      readonly packageName: string;
      readonly source: "provider-dir" | "bundled";
      readonly provider: RecognitionProvider;
    }
  | {
      readonly status: "failed";
      readonly packageName: string;
      readonly error: string;
      /** The provider id, when the manifest got far enough to have one. */
      readonly id?: string;
    };

export interface LoaderOptions {
  readonly providerDir: string;
  /** Imports a bundled provider by package name. Defaults to the app's own `import()`. */
  readonly importBundled?: (packageName: string) => Promise<unknown>;
}

const CONDITIONS = ["node", "import", "default"];

class LoadError extends Error {}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Resolve an `exports` target for the "." entry using our runtime conditions. */
function resolveExportsTarget(target: unknown): string | null {
  if (typeof target === "string") return target;
  if (Array.isArray(target)) {
    for (const t of target) {
      const r = resolveExportsTarget(t);
      if (r) return r;
    }
    return null;
  }
  if (!isObj(target)) return null;
  // Either a subpath map ({ ".": ... }) or a conditions object ({ import: ..., default: ... }).
  if (Object.keys(target).some((k) => k.startsWith("."))) return resolveExportsTarget(target["."]);
  for (const [condition, value] of Object.entries(target)) {
    if (CONDITIONS.includes(condition)) {
      const r = resolveExportsTarget(value);
      if (r) return r;
    }
  }
  return null;
}

/** Absolute entry file of `packageName` in the provider directory, or null if not installed there. */
async function resolveInProviderDir(providerDir: string, packageName: string): Promise<string | null> {
  const packageRoot = join(providerDir, "node_modules", ...packageName.split("/"));
  let pkgJson: unknown;
  try {
    pkgJson = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new LoadError(`unreadable package.json: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!isObj(pkgJson)) throw new LoadError("package.json is not an object");
  const target =
    pkgJson.exports !== undefined
      ? resolveExportsTarget(pkgJson.exports)
      : typeof pkgJson.main === "string"
        ? pkgJson.main
        : "index.js";
  if (!target) throw new LoadError('package.json "exports" has no entry usable by Node (import/node/default)');

  // The entry must stay inside the package, even after following symlinks.
  const root = await realpath(packageRoot);
  let entry: string;
  try {
    entry = await realpath(join(packageRoot, target));
  } catch {
    throw new LoadError(`entry file "${target}" does not exist`);
  }
  const rel = relative(root, entry);
  if (rel === "" || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) {
    throw new LoadError(`entry "${target}" points outside the package`);
  }
  return entry;
}

function isModuleNotFound(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  return code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND";
}

function looksLikeProvider(v: unknown): v is RecognitionProvider {
  return isObj(v) && isObj(v.manifest) && typeof v.create === "function";
}

async function importProvider(
  packageName: string,
  options: LoaderOptions,
): Promise<{ module: unknown; source: "provider-dir" | "bundled" }> {
  const entry = await resolveInProviderDir(options.providerDir, packageName);
  if (entry) {
    try {
      return { module: await import(pathToFileURL(entry).href), source: "provider-dir" };
    } catch (e) {
      throw new LoadError(`failed to load: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const importBundled = options.importBundled ?? ((name: string) => import(name));
  try {
    return { module: await importBundled(packageName), source: "bundled" };
  } catch (e) {
    if (isModuleNotFound(e)) {
      throw new LoadError(`not installed: run "npm install ${packageName}" in ${options.providerDir}`);
    }
    throw new LoadError(`failed to load: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Load the listed packages, in order. Never throws; each package gets a loaded/failed entry. */
export async function loadProviders(
  packageNames: readonly string[],
  options: LoaderOptions,
): Promise<LoadedProvider[]> {
  const results: LoadedProvider[] = [];
  const idOwners = new Map<string, string>();

  for (const packageName of packageNames) {
    try {
      const { module, source } = await importProvider(packageName, options);
      const provider = isObj(module) ? module.default : undefined;
      if (!looksLikeProvider(provider)) {
        throw new LoadError("default export is not a recognition provider (needs manifest and create)");
      }
      const problems = validateManifest(provider.manifest);
      if (problems.length > 0) {
        throw new LoadError(`invalid manifest: ${problems.map((p) => `${p.path} ${p.message}`).join("; ")}`);
      }
      const { id, apiVersion } = provider.manifest;
      if (!SUPPORTED_API_VERSIONS.includes(apiVersion)) {
        results.push({
          status: "failed",
          packageName,
          id,
          error: `built for provider API version ${String(apiVersion)}; this app supports ${SUPPORTED_API_VERSIONS.join(", ")}`,
        });
        continue;
      }
      const owner = idOwners.get(id);
      if (owner) {
        results.push({ status: "failed", packageName, id, error: `duplicate provider id "${id}" (already provided by ${owner})` });
        continue;
      }
      idOwners.set(id, packageName);
      results.push({ status: "loaded", packageName, source, provider });
    } catch (e) {
      results.push({
        status: "failed",
        packageName,
        error: e instanceof LoadError ? e.message : `failed to load: ${e instanceof Error ? e.message : String(e)}`,
      });
    }
  }
  return results;
}
