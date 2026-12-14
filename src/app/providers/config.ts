/**
 * `providers.json`: which provider packages to load, and which one is active.
 * Entries must be npm package names: never paths or URLs (no code from arbitrary locations).
 */
import { z } from "zod";

export interface ProviderConfig {
  readonly providers: readonly string[];
  readonly active: string | null;
}

// npm package name rules (lowercase, optional scope); this also excludes paths and URLs.
const PACKAGE_NAME = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;

const schema = z.strictObject({
  providers: z
    .array(z.string().regex(PACKAGE_NAME, "must be an npm package name (not a path or URL)"))
    .refine((list) => new Set(list).size === list.length, "must not list the same package twice"),
  active: z.string().min(1).nullable().optional(),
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
  return { ok: true, config: { providers: parsed.data.providers, active: parsed.data.active ?? null } };
}

export function serializeProviderConfig(config: ProviderConfig): string {
  return `${JSON.stringify({ providers: config.providers, active: config.active }, null, 2)}\n`;
}
