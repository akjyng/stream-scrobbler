import { describe, expect, it } from "vitest";
import { normaliseText, songKey } from "../../../src/core/song-key.js";

describe("normaliseText", () => {
  it.each([
    ["  Hello   World ", "hello world"],
    ["Beyoncé", "beyonce"],
    ["Simon & Garfunkel", "simon and garfunkel"],
    ["Song (Remastered 2011)", "song"],
    ["Song [Official Video]", "song"],
    ["Song (feat. Someone)", "song"],
    ["Artist feat. Someone Else", "artist"],
    ["Artist ft. Someone", "artist"],
    ["Artist Featuring Someone", "artist"],
    ["Song - Remastered 2009", "song"],
    ["Song - Live at Wembley", "song"],
    ["Song - Radio Edit", "song"],
    ["Don't Stop Me Now", "dont stop me now"],
    ["Song - Part 2", "song part 2"],
    ["AC/DC", "ac dc"],
  ])("%j → %j", (input, expected) => {
    expect(normaliseText(input)).toBe(expected);
  });

  it("falls back to the plain lowercased text if normalising would leave nothing", () => {
    expect(normaliseText("(Intro)")).toBe("(intro)");
  });
});

describe("songKey", () => {
  it("groups cosmetic variants of the same song", () => {
    const a = songKey("p", { artist: "Daft Punk feat. Pharrell Williams", title: "Get Lucky (Radio Edit)" });
    const b = songKey("p", { artist: "daft punk", title: "Get Lucky - Radio Edit" });
    expect(a).toBe(b);
  });

  it("keeps different songs apart", () => {
    expect(songKey("p", { artist: "A", title: "One" })).not.toBe(songKey("p", { artist: "A", title: "Two" }));
    expect(songKey("p", { artist: "A", title: "One" })).not.toBe(songKey("p", { artist: "B", title: "One" }));
  });

  it("prefers the provider's track id, namespaced by provider", () => {
    expect(songKey("audd", { artist: "A", title: "T", providerTrackId: "123" })).toBe("audd:id:123");
    expect(songKey("other", { artist: "A", title: "T", providerTrackId: "123" })).toBe("other:id:123");
  });
});
