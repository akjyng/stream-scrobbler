/**
 * `providers.json`: which provider packages to load, which one is active, and which local
 * provider folders the review page may install. `providers` entries must be npm package names:
 * never paths or URLs. `available` sources must be local folders: only someone who can edit
 * this file can add one, so the page can never install code from an arbitrary location.
 */
import { z } from "zod";

export interface AvailableProvider {
  readonly package: string;
  /** A local folder (absolute, or relative to the data directory) holding the built package. */
  readonly source: string;
  readonly name?: string;
  readonly description?: string;
}

export interface ProviderConfig {
  readonly providers: readonly string[];
  readonly active: string | null;
  readonly available?: readonly AvailableProvider[];
}

/** Shipped with the app: always loaded, whatever `providers` lists. */
export const BUILT_IN_PROVIDERS: readonly string[] = ["@stream-scrobbler/provider-audd"];

export function providersToLoad(config: ProviderConfig): string[] {
  return [...new Set([...BUILT_IN_PROVIDERS, ...config.providers])];
}

// A filesystem path: absolute, or starting with ./ or ../ (so not a URL, git spec or npm spec).
const LOCAL_PATH = /^(?:\/|\.{1,2}\/)[^:]*$/;

// npm package name rules (lowercase, optional scope); this also excludes paths and URLs.
const PACKAGE_NAME = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;

const schema = z.strictObject({
  providers: z
    .array(z.string().regex(PACKAGE_NAME, "must be an npm package name (not a path or URL)"))
    .refine((list) => new Set(list).size === list.length, "must not list the same package twice"),
  active: z.string().min(1).nullable().optional(),
  available: z
    .array(
      z.strictObject({
        package: z.string().regex(PACKAGE_NAME, "must be an npm package name"),
        source: z.string().regex(LOCAL_PATH, "must be a local folder (/abs/path, ./path or ../path)"),
        name: z.string().min(1).max(100).optional(),
        description: z.string().max(500).optional(),
      }),
    )
    .optional(),
});

export function parseProviderConfig(
  text: string,
): { ok: true; config: ProviderConfig } | { ok: false; error: string } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: `not valid JSON: ${e instanceof Error ? e.message : String(e)}` };
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    const error = parsed.error.issues
      .map((i) => `${i.path.length > 0 ? i.path.join(".") : "(root)"}: ${i.message}`)
      .join("; ");
    return { ok: false, error };
  }
  const { providers, active } = parsed.data;
  const available = parsed.data.available?.map(
    (a): AvailableProvider => ({
      package: a.package,
      source: a.source,
      ...(a.name !== undefined && { name: a.name }),
      ...(a.description !== undefined && { description: a.description }),
    }),
  );
  return { ok: true, config: { providers, active: active ?? null, ...(available !== undefined && { available }) } };
}

export function serializeProviderConfig(config: ProviderConfig): string {
  const { providers, active, available } = config;
  return `${JSON.stringify({ providers, active, ...(available !== undefined && { available }) }, null, 2)}\n`;
}
