import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installLocalProvider, type RunNpm } from "../../../src/app/providers/installer.js";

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
