import { describe, expect, it } from "vitest";
import { openDatabase } from "../../../src/app/db/database.js";
import { Repository } from "../../../src/app/db/repository.js";
import { DurationLookup, type MetadataSource } from "../../../src/app/metadata/duration-lookup.js";

const T0 = Date.UTC(2026, 11, 14);

function source(answers: (number | undefined | Error)[]): MetadataSource & { calls: number } {
  const s = {
    calls: 0,
    lookupDuration() {
      const a = answers[Math.min(s.calls, answers.length - 1)];
      s.calls += 1;
      return a instanceof Error ? Promise.reject(a) : Promise.resolve(a);
    },
  };
  return s;
}

function setup(sources: MetadataSource[]) {
  let now = T0;
  const repo = new Repository(openDatabase(":memory:"));
  const lookup = new DurationLookup(sources, repo, { now: () => now, timeoutMs: 50 });
  return { lookup, advance: (ms: number) => { now += ms; } };
}

describe("DurationLookup", () => {
  it("returns the first source's answer and caches it by normalised artist and title", async () => {
    const a = source([215]);
    const { lookup } = setup([a]);
    expect(await lookup.lookup({ artist: "Daft Punk", title: "Get Lucky" })).toBe(215);
    expect(await lookup.lookup({ artist: "daft punk", title: "Get Lucky (Radio Edit)" })).toBe(215);
    expect(a.calls).toBe(1);
  });

  it("falls through to the next source when one has no answer", async () => {
    const { lookup } = setup([source([undefined]), source([180])]);
    expect(await lookup.lookup({ artist: "A", title: "T" })).toBe(180);
  });

  it("caches a miss for a day, then asks again", async () => {
    const a = source([undefined, 200]);
    const { lookup, advance } = setup([a]);
    expect(await lookup.lookup({ artist: "A", title: "T" })).toBeUndefined();
    expect(await lookup.lookup({ artist: "A", title: "T" })).toBeUndefined();
    expect(a.calls).toBe(1);
    advance(25 * 3_600_000);
    expect(await lookup.lookup({ artist: "A", title: "T" })).toBe(200);
  });

  it("does not cache a miss caused by an error, and never throws", async () => {
    const a = source([new Error("503"), 190]);
    const { lookup } = setup([a]);
    expect(await lookup.lookup({ artist: "A", title: "T" })).toBeUndefined();
    expect(await lookup.lookup({ artist: "A", title: "T" })).toBe(190);
  });

  it("gives up on a slow source after the timeout", async () => {
    const slow: MetadataSource = { lookupDuration: () => new Promise(() => undefined) };
    const { lookup } = setup([slow]);
    expect(await lookup.lookup({ artist: "A", title: "T" })).toBeUndefined();
  });
});
