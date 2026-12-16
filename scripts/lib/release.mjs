// Pure parts of scripts/build-release.mjs (types in release.d.mts).
import { createHash } from "node:crypto";

export const xpiName = (version) => `livestream-scrobbler-firefox-${version}.xpi`;

/** The file Firefox reads to find updates. */
export function updateManifest(manifest, xpi, repoUrl) {
  const { version } = manifest;
  const { id, strict_min_version } = manifest.browser_specific_settings.gecko;
  const update = {
    version,
    update_link: `${repoUrl}/releases/download/v${version}/${xpiName(version)}`,
    update_hash: `sha256:${createHash("sha256").update(xpi).digest("hex")}`,
    applications: { gecko: { strict_min_version } },
  };
  return { addons: { [id]: { updates: [update] } } };
}

/** Why a signed extension can't be released, or undefined if it can. */
export function checkSigned(files, signed, ours) {
  if (!files.some((f) => /^META-INF\/mozilla\.(rsa|sf)$/.test(f))) return "it isn't signed by Mozilla";
  const id = signed.browser_specific_settings.gecko.id;
  if (id !== ours.browser_specific_settings.gecko.id) return `it is a different add-on (${id})`;
  if (signed.version !== ours.version) return `it is version ${signed.version}, but this is ${ours.version}`;
  return undefined;
}
