import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ItunesSource } from "../../../src/app/metadata/itunes.js";

const fixture = readFileSync(new URL("../../fixtures/itunes/search-get-lucky.json", import.meta.url), "utf8");

function fetchReturning(status: number, body: string, seen: string[] = []): typeof fetch {
  return (input) => {
    seen.push(input instanceof Request ? input.url : input.toString());
    return Promise.resolve(new Response(body, { status, headers: { "content-type": "text/javascript" } }));
  };
}
const signal = () => new AbortController().signal;

describe("ItunesSource", () => {
  it("searches by artist and title and returns the best match's duration in seconds", async () => {
    const seen: string[] = [];
    const src = new ItunesSource(fetchReturning(200, fixture, seen));
    const d = await src.lookupDuration({ artist: "Daft Punk", title: "Get Lucky" }, signal());
    expect(d).toBeCloseTo(369.629, 3);
    expect(seen[0]).toMatch(/^https:\/\/itunes\.apple\.com\/search\?/);
    expect(new URL(seen[0] ?? "").searchParams.get("term")).toBe("Daft Punk Get Lucky");
    expect(new URL(seen[0] ?? "").searchParams.get("entity")).toBe("song");
  });

  it("ignores results by a different artist", async () => {
    const src = new ItunesSource(fetchReturning(200, fixture));
    expect(await src.lookupDuration({ artist: "Someone Else", title: "Get Lucky" }, signal())).toBeUndefined();
  });

  it("returns undefined when nothing matches", async () => {
    const src = new ItunesSource(fetchReturning(200, '{"resultCount":0,"results":[]}'));
    expect(await src.lookupDuration({ artist: "A", title: "B" }, signal())).toBeUndefined();
  });

  it.each([403, 429, 503])("throws on HTTP %i so the miss is not cached", async (status) => {
    const src = new ItunesSource(fetchReturning(status, "busy"));
    await expect(src.lookupDuration({ artist: "A", title: "B" }, signal())).rejects.toThrow(String(status));
  });

  it("throws on a response it does not understand", async () => {
    const src = new ItunesSource(fetchReturning(200, '{"unexpected":true}'));
    await expect(src.lookupDuration({ artist: "A", title: "B" }, signal())).rejects.toThrow(/unexpected/i);
  });
});
