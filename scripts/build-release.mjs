/* global console, process */
// Collects the files for a GitHub release in dist/release (needs `zip` and `unzip`).
//   npm run package:release                    the app, the Chrome extension, and the Firefox
//                                              extension to upload to Mozilla for signing
//   npm run package:release -- <signed.xpi>    adds the signed extension and its update file
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkSigned, updateManifest, xpiName } from "./lib/release.mjs";

const REPO = "https://github.com/akjyng/stream-scrobbler";
const out = "dist/release";
const manifest = JSON.parse(readFileSync("extension/manifest.firefox.json", "utf8"));
const { version } = manifest;
const signedPath = process.argv[2];
const run = (cmd, args, options = {}) => execFileSync(cmd, args, { stdio: "inherit", ...options });
const read = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8" });

if (signedPath === undefined) {
  if (read("git", ["status", "--porcelain"]).trim() !== "") {
    console.error("Commit your changes first, so the release matches a commit.");
    process.exit(1);
  }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  run(process.execPath, ["scripts/build-extension.mjs"]);
  run(process.execPath, ["scripts/build-desktop.mjs"]);
  const zip = (folder, name) => run("zip", ["-qr", resolve(out, name), ".", "-x", "*.map"], { cwd: folder });
  zip("extension/dist/chrome", `livestream-scrobbler-chrome-${version}.zip`);
  mkdirSync(join(out, "to-sign"));
  zip("extension/dist/firefox", `to-sign/livestream-scrobbler-firefox-${version}-unsigned.zip`);
  run("git", ["archive", "--format=zip", "-o", join(out, "to-sign", `source-${version}.zip`), "HEAD"]);
  const app = `livestream-scrobbler-windows-${version}.zip`;
  copyFileSync(join("dist/desktop", app), join(out, app));
  console.log(`\nFiles are in ${out}. Next: get the zip in ${out}/to-sign signed (docs/releasing.md).`);
} else {
  if (!existsSync(out)) {
    console.error("Run `npm run package:release` first.");
    process.exit(1);
  }
  const files = read("unzip", ["-Z1", signedPath]).trim().split("\n");
  const problem = checkSigned(files, JSON.parse(read("unzip", ["-p", signedPath, "manifest.json"])), manifest);
  if (problem !== undefined) {
    console.error(`Can't release ${signedPath}: ${problem}.`);
    process.exit(1);
  }
  copyFileSync(signedPath, join(out, xpiName(version)));
  writeFileSync(join(out, "updates.json"), `${JSON.stringify(updateManifest(manifest, readFileSync(signedPath), REPO), null, 2)}\n`);
  console.log(`Ready: attach every file directly inside ${out} to the release v${version} (docs/releasing.md).`);
}
