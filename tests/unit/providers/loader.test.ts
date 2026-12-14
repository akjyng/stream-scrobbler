import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fakeProvider from "@stream-scrobbler/provider-fake";
import { loadProviders, type LoadedProvider } from "../../../src/app/providers/loader.js";

let dir: string;

function manifest(id: string, extra: Record<string, unknown> = {}) {
  return {
    id, name: id, version: "1.0.0", apiVersion: 1, description: "fixture", official: true,
    audio: { sampleRate: 16000, channels: 1, clipLengthSec: { min: 5, max: 10, default: 8 } },
    limits: { minIntervalSec: 10, billing: "free" }, settings: [],
    capabilities: { songOffset: false, duration: false }, ...extra,
  };
}

function providerModule(m: object): string {
  return `export default { manifest: ${JSON.stringify(m)}, create: async () => ({ recognise: async () => ({ kind: "no-match" }) }) };\n`;
}

async function pkg(name: string, packageJson: object, files: Record<string, string>): Promise<void> {
  const root = join(dir, "node_modules", name);
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "package.json"), JSON.stringify({ name, version: "1.0.0", type: "module", ...packageJson }));
  for (const [file, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), content);
  }
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "providers-"));
  await pkg("good-provider", { exports: { ".": { import: "./main.js" } } }, { "main.js": providerModule(manifest("good")) });
  await pkg("@scope/main-only", { main: "lib/entry.js" }, { "lib/entry.js": providerModule(manifest("main-only")) });
  await pkg("nested-conditions", { exports: { ".": { node: { import: "./n.js" }, default: "./d.js" } } }, {
    "n.js": providerModule(manifest("nested")),
    "d.js": "export default 1;",
  });
  await pkg("bad-manifest", { exports: "./i.js" }, { "i.js": providerModule(manifest("Bad Id")) });
  await pkg("future-api", { exports: "./i.js" }, { "i.js": providerModule(manifest("future", { apiVersion: 2 })) });
  await pkg("throws-on-import", { exports: "./i.js" }, { "i.js": 'throw new Error("kaboom");\n' });
  await pkg("not-a-provider", { exports: "./i.js" }, { "i.js": "export default 42;\n" });
  await pkg("dup-a", { exports: "./i.js" }, { "i.js": providerModule(manifest("dup")) });
  await pkg("dup-b", { exports: "./i.js" }, { "i.js": providerModule(manifest("dup")) });
  await pkg("escapes", { exports: "./../good-provider/main.js" }, {});
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const noBundled = (name: string) => Promise.reject(Object.assign(new Error(`Cannot find package '${name}'`), { code: "ERR_MODULE_NOT_FOUND" }));

async function loadOne(
  name: string,
  importBundled: (packageName: string) => Promise<unknown> = noBundled,
): Promise<LoadedProvider> {
  const [result] = await loadProviders([name], { providerDir: dir, importBundled });
  if (!result) throw new Error("no result");
  return result;
}

describe("loadProviders", () => {
  it("loads a provider from the provider directory via package exports", async () => {
    const r = await loadOne("good-provider");
    expect(r).toMatchObject({ status: "loaded", packageName: "good-provider", source: "provider-dir" });
    if (r.status === "loaded") expect(r.provider.manifest.id).toBe("good");
  });

  it("falls back to package.json main, and supports scoped names", async () => {
    expect(await loadOne("@scope/main-only")).toMatchObject({ status: "loaded", source: "provider-dir" });
  });

  it("follows nested export conditions, preferring node/import", async () => {
    const r = await loadOne("nested-conditions");
    expect(r.status === "loaded" && r.provider.manifest.id).toBe("nested");
  });

  it("loads bundled providers when not in the provider directory", async () => {
    const r = await loadOne("@stream-scrobbler/provider-fake", (name) =>
      name === "@stream-scrobbler/provider-fake" ? Promise.resolve({ default: fakeProvider }) : noBundled(name),
    );
    expect(r).toMatchObject({ status: "loaded", source: "bundled" });
  });

  it.each([
    ["missing-provider", /not installed/],
    ["bad-manifest", /invalid manifest: id/],
    ["future-api", /API version 2.*supports 1/],
    ["throws-on-import", /failed to load: kaboom/],
    ["not-a-provider", /not a recognition provider/],
    ["escapes", /outside the package/],
  ])("reports %s as failed with a reason", async (name, reason) => {
    const r = await loadOne(name);
    expect(r.status).toBe("failed");
    if (r.status === "failed") expect(r.error).toMatch(reason);
  });

  it("isolates failures: other providers still load", async () => {
    const results = await loadProviders(["throws-on-import", "good-provider", "bad-manifest"], { providerDir: dir, importBundled: noBundled });
    expect(results.map((r) => r.status)).toEqual(["failed", "loaded", "failed"]);
  });

  it("rejects a second provider with an id already loaded", async () => {
    const results = await loadProviders(["dup-a", "dup-b"], { providerDir: dir, importBundled: noBundled });
    expect(results[0]?.status).toBe("loaded");
    expect(results[1]).toMatchObject({ status: "failed", id: "dup" });
    if (results[1]?.status === "failed") expect(results[1].error).toMatch(/duplicate provider id "dup".*dup-a/);
  });
});
