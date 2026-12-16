export interface Manifest {
  readonly version: string;
  readonly browser_specific_settings: { readonly gecko: { readonly id: string; readonly strict_min_version?: string } };
}
export function xpiName(version: string): string;
export function updateManifest(manifest: Manifest, xpi: Uint8Array, repoUrl: string): unknown;
export function checkSigned(files: readonly string[], signed: Manifest, ours: Manifest): string | undefined;
