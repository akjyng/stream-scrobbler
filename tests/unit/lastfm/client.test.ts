import { describe, expect, it } from "vitest";
import { LastfmClient, LastfmError } from "../../../src/app/lastfm/client.js";
import { apiSig } from "../../../src/core/lastfm.js";

interface Sent { url: string; method: string; body: URLSearchParams }

function fakeFetch(responses: (Response | Error)[]) {
  const sent: Sent[] = [];
  const fn = ((input: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: input instanceof Request ? input.url : input.toString(), method: init?.method ?? "GET", body: new URLSearchParams(init?.body as string) });
    const next = responses.shift();
    if (next === undefined) return Promise.reject(new Error("no more responses"));
    if (next instanceof Error) return Promise.reject(next);
    return Promise.resolve(next);
  }) as typeof fetch;
  return { fn, sent };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const client = (f: typeof fetch) => new LastfmClient({ apiKey: "KEY", sharedSecret: "SECRET", fetch: f });

describe("LastfmClient", () => {
  it("builds the web auth URL with the callback", () => {
    const url = new URL(client(fakeFetch([]).fn).authUrl("http://127.0.0.1:8790/lastfm/callback?state=abc"));
    expect(url.origin + url.pathname).toBe("https://www.last.fm/api/auth/");
    expect(url.searchParams.get("api_key")).toBe("KEY");
    expect(url.searchParams.get("cb")).toBe("http://127.0.0.1:8790/lastfm/callback?state=abc");
  });

  it("gets a session with a signed POST over HTTPS", async () => {
    const { fn, sent } = fakeFetch([json({ session: { name: "someone", key: "SK", subscriber: 0 } })]);
    expect(await client(fn).getSession("TOKEN")).toEqual({ name: "someone", key: "SK" });
    const req = sent[0];
    expect(req?.url).toBe("https://ws.audioscrobbler.com/2.0/");
    expect(req?.method).toBe("POST");
    expect(Object.fromEntries(req?.body ?? [])).toMatchObject({ method: "auth.getSession", api_key: "KEY", token: "TOKEN", format: "json" });
    const params = Object.fromEntries(req?.body ?? []);
    const { api_sig: sig, ...rest } = params;
    expect(sig).toBe(apiSig(rest, "SECRET"));
  });

  it("checks credentials with a signed auth.getToken", async () => {
    const { fn, sent } = fakeFetch([json({ token: "T" }), json({ error: 13, message: "Invalid method signature supplied" }, 403)]);
    await client(fn).checkCredentials();
    expect(Object.fromEntries(sent[0]?.body ?? [])).toMatchObject({ method: "auth.getToken", api_key: "KEY" });
    await expect(client(fn).checkCredentials()).rejects.toMatchObject({ kind: "config", code: 13 });
  });

  it("scrobbles a batch with the session key and returns per-track outcomes", async () => {
    const { fn, sent } = fakeFetch([json({ scrobbles: { "@attr": { accepted: 1, ignored: 0 }, scrobble: { ignoredMessage: { code: "0", "#text": "" } } } })]);
    const out = await client(fn).scrobble("SK", [{ id: "p1", artist: "A", title: "T", startedAt: 1_765_745_563_000 }]);
    expect(out).toEqual([{ id: "p1", outcome: "accepted" }]);
    expect(Object.fromEntries(sent[0]?.body ?? [])).toMatchObject({ method: "track.scrobble", sk: "SK", "artist[0]": "A", "track[0]": "T", "timestamp[0]": "1765745563" });
  });

  it.each([
    [9, "session"],
    [4, "session"],
    [14, "session"],
    [15, "session"],
    [8, "transient"],
    [11, "transient"],
    [16, "transient"],
    [29, "rate-limited"],
    [6, "rejected"],
    [10, "config"],
    [13, "config"],
    [26, "config"],
  ])("maps Last.fm error %i to %s", async (code, kind) => {
    const { fn } = fakeFetch([json({ error: code, message: "msg" }, 400)]);
    const err = await client(fn).getSession("T").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LastfmError);
    expect(err).toMatchObject({ kind, code });
    expect((err as Error).message).toContain("msg");
  });

  it("treats HTTP 5xx, network errors and non-JSON bodies as transient", async () => {
    for (const r of [new Response("bad gateway", { status: 502 }), new TypeError("fetch failed"), new Response("<html>", { status: 200 })]) {
      const err = await client(fakeFetch([r]).fn).getSession("T").catch((e: unknown) => e);
      expect(err).toMatchObject({ kind: "transient" });
    }
  });

  it("rejects a session response without a key", async () => {
    const err = await client(fakeFetch([json({ session: {} })]).fn).getSession("T").catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: "transient" });
  });
});
