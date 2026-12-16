/* global console */
// Bundles the extension for Chrome (extension/dist/chrome) and Firefox (extension/dist/firefox).
// Load either folder unpacked / as a temporary add-on.
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { build } from "esbuild";

const common = { bundle: true, sourcemap: true, logLevel: "warning" };

async function chrome() {
  const out = "extension/dist/chrome";
  mkdirSync(out, { recursive: true });
  await build({
    ...common,
    entryPoints: ["background", "offscreen", "options", "sidepanel", "popup", "capture-worklet"].map((n) => `extension/src/${n}.ts`),
    outdir: out,
    format: "esm",
    target: "chrome116",
  });
  for (const f of ["manifest.json", "offscreen.html", "options.html", "sidepanel.html", "popup.html"]) cpSync(`extension/${f}`, `${out}/${f}`);
  console.log(`Chrome extension built in ${out}`);
}

async function firefox() {
  const out = "extension/dist/firefox";
  mkdirSync(out, { recursive: true });
  // Background and content scripts are classic scripts in Firefox: bundle as IIFE.
  await build({
    ...common,
    entryPoints: { background: "extension/src/firefox/background.ts", content: "extension/src/firefox/content.ts" },
    outdir: out,
    format: "iife",
    target: "firefox140",
  });
  await build({ ...common, entryPoints: ["extension/src/options.ts", "extension/src/sidepanel.ts", "extension/src/popup.ts"], outdir: out, format: "esm", target: "firefox140" });
  cpSync("extension/manifest.firefox.json", `${out}/manifest.json`);
  for (const f of ["options.html", "sidepanel.html", "popup.html"]) cpSync(`extension/${f}`, `${out}/${f}`);
  cpSync("extension/icons", `${out}/icons`, { recursive: true });
  console.log(`Firefox extension built in ${out}`);
}

rmSync("extension/dist", { recursive: true, force: true });
await chrome();
await firefox();
