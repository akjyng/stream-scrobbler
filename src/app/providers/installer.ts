/**
 * Installs a provider from a local folder listed under `available` in providers.json.
 * A copy is installed (--install-links), with install scripts disabled and nothing fetched for
 * the provider itself, so later changes to the folder never reach the app without a reinstall.
 */
import { execFile } from "node:child_process";
import { cp, lstat, mkdir, readFile, rename, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { AvailableProvider } from "./config.js";

export type RunNpm = (args: string[], cwd: string) => Promise<{ ok: true } | { ok: false; output: string }>;

const INSTALL_TIMEOUT_MS = 180_000;

export const runNpm: RunNpm = (args, cwd) =>
  new Promise((done) => {
    execFile("npm", args, { cwd, timeout: INSTALL_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      done(error ? { ok: false, output: `${error.message}\n${stderr || stdout}`.trim() } : { ok: true });
    });
  });

interface SourcePackage {
  readonly folder: string;
  readonly version: string;
  readonly dependencies: readonly string[];
}

/** Read the folder's package.json and check it is the package the entry names. */
async function readSource(entry: AvailableProvider, dataDir: string): Promise<{ ok: true; source: SourcePackage } | { ok: false; error: string }> {
  const folder = resolve(dataDir, entry.source);
  let pkg: { name?: unknown; version?: unknown; dependencies?: unknown };
  try {
    pkg = JSON.parse(await readFile(join(folder, "package.json"), "utf8")) as typeof pkg;
  } catch {
    return { ok: false, error: `no package.json in ${folder}: is the provider built there?` };
  }
  if (pkg.name !== entry.package) {
    return { ok: false, error: `the package in ${folder} is "${String(pkg.name)}", not "${entry.package}"` };
  }
  const dependencies = typeof pkg.dependencies === "object" && pkg.dependencies !== null ? Object.keys(pkg.dependencies) : [];
  return { ok: true, source: { folder, version: typeof pkg.version === "string" ? pkg.version : "unknown", dependencies } };
}

export type InstallResult = { ok: true; version: string } | { ok: false; error: string };

export async function installLocalProvider(
  entry: AvailableProvider,
  options: { readonly dataDir: string; readonly runNpm?: RunNpm },
): Promise<InstallResult> {
  const read = await readSource(entry, options.dataDir);
  if (!read.ok) return read;
  const result = await (options.runNpm ?? runNpm)(
    ["install", "--install-links", "--ignore-scripts", "--no-audit", "--no-fund", "--save", read.source.folder],
    join(options.dataDir, "providers"),
  );
  if (!result.ok) return { ok: false, error: `npm install failed: ${result.output.slice(-2000)}` };
  return { ok: true, version: read.source.version };
}

const NOT_COPIED = new Set(["node_modules", ".git"]);

/**
 * Install without npm, for the desktop app, where npm may not exist: a plain copy, so only
 * providers without dependencies of their own can be installed this way.
 */
export async function copyLocalProvider(entry: AvailableProvider, options: { readonly dataDir: string }): Promise<InstallResult> {
  const read = await readSource(entry, options.dataDir);
  if (!read.ok) return read;
  const { folder, version, dependencies } = read.source;
  if (dependencies.length > 0) {
    return { ok: false, error: `the provider needs other packages (${dependencies.join(", ")}), which the desktop app can't install` };
  }
  const target = join(options.dataDir, "providers", "node_modules", ...entry.package.split("/"));
  const staging = `${target}.installing`;
  try {
    await mkdir(dirname(target), { recursive: true });
    await rm(staging, { recursive: true, force: true });
    await cp(folder, staging, {
      recursive: true,
      filter: async (path) => {
        if (path !== folder && NOT_COPIED.has(basename(path))) return false;
        if ((await lstat(path)).isSymbolicLink()) throw new Error(`it contains a link (${path}), which isn't copied`);
        return true;
      },
    });
    // Swap only once the copy is complete, so a failed copy leaves the old version in place.
    await rm(target, { recursive: true, force: true });
    await rename(staging, target);
  } catch (e) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    return { ok: false, error: `couldn't copy the provider: ${e instanceof Error ? e.message : String(e)}` };
  }
  return { ok: true, version };
}
