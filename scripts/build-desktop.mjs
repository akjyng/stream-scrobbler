/* global console, process */
// Builds the Windows desktop app into dist/desktop, plus a zip to share (needs `zip`).
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { packager } from "@electron/packager";
import { build } from "esbuild";

const NAME = "Livestream Scrobbler";
const out = "dist/desktop";
const stage = "dist/desktop-stage";
const { version, devDependencies } = JSON.parse(readFileSync("package.json", "utf8"));

execFileSync(process.execPath, ["scripts/build-ui.mjs"], { stdio: "inherit" });
for (const dir of [out, stage]) rmSync(dir, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });

const { metafile } = await build({
  entryPoints: { main: "src/desktop/main.ts" },
  outdir: stage,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  conditions: ["source"],
  external: ["electron"],
  // Bundled CommonJS packages call require(), which ES modules don't have.
  banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);' },
  metafile: true,
  logLevel: "warning",
});
cpSync("dist/ui", join(stage, "ui"), { recursive: true, filter: (f) => !f.endsWith(".map") });
cpSync("desktop/icon.ico", join(stage, "icon.ico"));
writeFileSync(join(stage, "package.json"), JSON.stringify({ name: "livestream-scrobbler", productName: NAME, version, type: "module", main: "main.js" }));

// The bundle contains other people's code: ship their licences with it.
const packages = new Set(["node_modules/preact"]);
for (const input of Object.keys(metafile.inputs)) {
  const match = /^(?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/.exec(input);
  if (match) packages.add(match[0]);
}
const notices = [...packages].sort().map((dir) => {
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const file = readdirSync(dir).find((f) => /^licen[cs]e/i.test(f));
  return `${pkg.name} ${pkg.version} (${pkg.license})\n\n${file ? readFileSync(join(dir, file), "utf8").trim() : "No licence file in the package."}`;
});

const [folder] = await packager({
  dir: stage,
  out,
  name: NAME,
  platform: "win32",
  arch: "x64",
  electronVersion: devDependencies.electron,
  appVersion: version,
  icon: "desktop/icon.ico",
  asar: true,
  prune: false,
  overwrite: true,
  win32metadata: { CompanyName: "akjyng", FileDescription: NAME, ProductName: NAME },
});
cpSync("LICENSE", join(folder, "LICENSE-livestream-scrobbler.txt"));
writeFileSync(join(folder, "THIRD-PARTY-LICENSES.txt"), notices.join(`\n\n${"-".repeat(72)}\n\n`));
rmSync(stage, { recursive: true, force: true });

const zip = resolve(out, `livestream-scrobbler-windows-${version}.zip`);
if (existsSync(zip)) rmSync(zip);
execFileSync("zip", ["-qr", zip, "."], { cwd: folder });
console.log(`desktop app built in ${folder}\nzip: ${zip}`);
