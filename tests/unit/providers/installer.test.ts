import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { copyLocalProvider, installLocalProvider, type RunNpm } from "../../../src/app/providers/installer.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "scrobbler-install-"));
  await mkdir(join(dir, "data", "providers"), { recursive: true });
  await mkdir(join(dir, "provider-x"));
  await writeFile(join(dir, "provider-x", "package.json"), JSON.stringify({ name: "scrobbler-provider-x", version: "1.2.0" }));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function recorder(result: { ok: true } | { ok: false; output: string } = { ok: true }) {
  const calls: { args: string[]; cwd: string }[] = [];
  const run: RunNpm = (args, cwd) => {
    calls.push({ args, cwd });
    return Promise.resolve(result);
  };
  return { calls, run };
}

describe("installLocalProvider", () => {
  it("installs a copy of the folder with scripts disabled, resolving the source against the data directory", async () => {
    const { calls, run } = recorder();
    const r = await installLocalProvider({ package: "scrobbler-provider-x", source: "../provider-x" }, { dataDir: join(dir, "data"), runNpm: run });
    expect(r).toEqual({ ok: true, version: "1.2.0" });
    expect(calls).toEqual([
      {
        cwd: join(dir, "data", "providers"),
        args: ["install", "--install-links", "--ignore-scripts", "--no-audit", "--no-fund", "--save", join(dir, "provider-x")],
      },
    ]);
  });

  it("refuses a folder whose package name differs from the entry", async () => {
    const { calls, run } = recorder();
    const r = await installLocalProvider({ package: "something-else", source: join(dir, "provider-x") }, { dataDir: join(dir, "data"), runNpm: run });
    expect(r).toEqual({ ok: false, error: expect.stringContaining('is "scrobbler-provider-x", not "something-else"') as string });
    expect(calls).toEqual([]);
  });

  it("refuses a missing folder", async () => {
    const { run } = recorder();
    const r = await installLocalProvider({ package: "p", source: join(dir, "nope") }, { dataDir: join(dir, "data"), runNpm: run });
    expect(r).toEqual({ ok: false, error: expect.stringContaining("no package.json") as string });
  });

  it("reports npm's output when the install fails", async () => {
    const { run } = recorder({ ok: false, output: "npm ERR! something broke" });
    const r = await installLocalProvider({ package: "scrobbler-provider-x", source: join(dir, "provider-x") }, { dataDir: join(dir, "data"), runNpm: run });
    expect(r).toEqual({ ok: false, error: expect.stringContaining("npm ERR! something broke") as string });
  });
});

describe("copyLocalProvider", () => {
  const entry = { package: "scrobbler-provider-x", source: "../provider-x" };
  const source = () => join(dir, "provider-x");
  const target = () => join(dir, "data", "providers", "node_modules", "scrobbler-provider-x");
  const copy = () => copyLocalProvider(entry, { dataDir: join(dir, "data") });

  it("copies the package without npm, leaving out development folders", async () => {
    await mkdir(join(source(), "dist"));
    await writeFile(join(source(), "dist", "index.js"), "export default 1;");
    for (const d of ["node_modules", ".git"]) {
      await mkdir(join(source(), d));
      await writeFile(join(source(), d, "x"), "x");
    }
    expect(await copy()).toEqual({ ok: true, version: "1.2.0" });
    expect(await readFile(join(target(), "dist", "index.js"), "utf8")).toBe("export default 1;");
    expect(existsSync(join(target(), "node_modules"))).toBe(false);
    expect(existsSync(join(target(), ".git"))).toBe(false);
  });

  it("replaces an earlier copy completely", async () => {
    await writeFile(join(source(), "old.js"), "old");
    await copy();
    await rm(join(source(), "old.js"));
    await writeFile(join(source(), "new.js"), "new");
    expect(await copy()).toMatchObject({ ok: true });
    expect(existsSync(join(target(), "old.js"))).toBe(false);
    expect(existsSync(join(target(), "new.js"))).toBe(true);
  });

  it("refuses a package that needs other packages, as there is no npm to fetch them", async () => {
    await writeFile(join(source(), "package.json"), JSON.stringify({ name: "scrobbler-provider-x", version: "1.2.0", dependencies: { left: "1" } }));
    expect(await copy()).toEqual({ ok: false, error: expect.stringContaining("needs other packages (left)") as string });
    expect(existsSync(target())).toBe(false);
  });

  it("refuses links, which could point outside the package", async () => {
    await symlink(join(dir, "data"), join(source(), "link"));
    expect(await copy()).toEqual({ ok: false, error: expect.stringContaining("link") as string });
    expect(existsSync(target())).toBe(false);
  });

  it("refuses a wrong package name", async () => {
    expect(await copyLocalProvider({ ...entry, package: "other" }, { dataDir: join(dir, "data") })).toMatchObject({ ok: false });
  });
});
