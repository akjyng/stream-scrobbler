/* global console */
// Bundles the review page into dist/ui (served by the local app at /).
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { build } from "esbuild";

const out = "dist/ui";
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build({
  entryPoints: ["src/ui/app.tsx"],
  outdir: out,
  bundle: true,
  format: "esm",
  target: "es2022",
  jsx: "automatic",
  jsxImportSource: "preact",
  conditions: ["source"],
  sourcemap: true,
  minify: true,
  logLevel: "warning",
});
for (const f of ["index.html", "style.css"]) cpSync(`src/ui/${f}`, `${out}/${f}`);
cpSync("extension/icons/icon.svg", `${out}/icon.svg`);
console.log(`review page built in ${out}`);
