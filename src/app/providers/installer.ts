/**
 * Installs a provider from a local folder listed under `available` in providers.json.
 * A copy is installed (--install-links), with install scripts disabled and nothing fetched for
 * the provider itself, so later changes to the folder never reach the app without a reinstall.
 */
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { AvailableProvider } from "./config.js";

export type RunNpm = (args: string[], cwd: string) => Promise<{ ok: true } | { ok: false; output: string }>;

const INSTALL_TIMEOUT_MS = 180_000;

export const runNpm: RunNpm = (args, cwd) =>
  new Promise((done) => {
    execFile("npm", args, { cwd, timeout: INSTALL_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      done(error ? { ok: false, output: `${error.message}\n${stderr || stdout}`.trim() } : { ok: true });
    });
  });

export async function installLocalProvider(
  entry: AvailableProvider,
  options: { readonly dataDir: string; readonly runNpm?: RunNpm },
): Promise<{ ok: true; version: string } | { ok: false; error: string }> {
  const folder = resolve(options.dataDir, entry.source);
  let pkg: { name?: unknown; version?: unknown };
  try {
    pkg = JSON.parse(await readFile(join(folder, "package.json"), "utf8")) as { name?: unknown; version?: unknown };
  } catch {
    return { ok: false, error: `no package.json in ${folder}: is the provider built there?` };
  }
  if (pkg.name !== entry.package) {
    return { ok: false, error: `the package in ${folder} is "${String(pkg.name)}", not "${entry.package}"` };
  }
  const result = await (options.runNpm ?? runNpm)(
    ["install", "--install-links", "--ignore-scripts", "--no-audit", "--no-fund", "--save", folder],
    join(options.dataDir, "providers"),
  );
  if (!result.ok) return { ok: false, error: `npm install failed: ${result.output.slice(-2000)}` };
  return { ok: true, version: typeof pkg.version === "string" ? pkg.version : "unknown" };
}
