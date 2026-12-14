/* global console */
// Bundles the extension into extension/dist (load that folder unpacked in Chrome).
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { build } from "esbuild";

const out = "extension/dist";
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build({
  entryPoints: ["background", "offscreen", "options", "capture-worklet"].map((n) => `extension/src/${n}.ts`),
  outdir: out,
  bundle: true,
  format: "esm",
  target: "chrome116",
  sourcemap: true,
  logLevel: "info",
});
for (const f of ["manifest.json", "offscreen.html", "options.html"]) cpSync(`extension/${f}`, `${out}/${f}`);
console.log(`extension built in ${out}`);
