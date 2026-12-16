import { describe, expect, it } from "vitest";
import { findDuplicates, type DuplicateCandidate } from "../../../src/core/duplicates.js";

const MIN = 60_000;
const play = (id: string, minute: number, over: Partial<DuplicateCandidate> = {}): DuplicateCandidate => ({
  id, artist: "Sueb sung", title: "Dear Spring", start: minute * MIN, counts: true, ...over,
});
const pairs = (plays: DuplicateCandidate[]) => Object.fromEntries([...findDuplicates(plays)].map(([id, d]) => [id, d.id]));

describe("findDuplicates", () => {
  it("pairs the same song heard twice close together, whatever the spelling", () => {
    expect(pairs([play("a", 0), play("b", 8, { artist: "SUEB SUNG", title: "Dear Spring (Remastered)" })])).toEqual({ a: "b", b: "a" });
  });
  it("leaves repeats further apart alone", () => {
    expect(pairs([play("a", 0), play("b", 15)])).toEqual({ a: "b", b: "a" });
    expect(pairs([play("a", 0), play("b", 16)])).toEqual({});
  });
  it("needs the same artist and title", () => {
    expect(pairs([play("a", 0), play("b", 1, { title: "Other" }), play("c", 1, { artist: "Other" })])).toEqual({});
  });
  it("names the closest one", () => {
    expect(pairs([play("a", 0), play("b", 10), play("c", 13)])).toEqual({ a: "b", b: "c", c: "b" });
  });
  it("warns about an unconfirmed match near a confirmed one, but not the other way round", () => {
    expect(pairs([play("a", 0), play("b", 5, { counts: false })])).toEqual({ b: "a" });
  });
});
