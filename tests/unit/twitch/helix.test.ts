import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HelixClient, HelixError } from "../../../src/app/twitch/helix.js";

const fixture = (name: string) => readFileSync(new URL(`../../fixtures/twitch/${name}.json`, import.meta.url), "utf8");
const T0 = Date.UTC(2026, 11, 14, 19, 0, 0);

interface Call { url: string; method: string; headers: Record<string, string>; body?: string }

function fakeTwitch(routes: Record<string, ((call: Call) => Response)[]>) {
  const calls: Call[] = [];
  const counters: Record<string, number> = {};
  const fetchFn: typeof fetch = (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    const call: Call = { url, method: init?.method ?? "GET", headers: Object.fromEntries(new Headers(init?.headers).entries()), ...(typeof init?.body === "string" ? { body: init.body } : init?.body instanceof URLSearchParams ? { body: init.body.toString() } : {}) };
    calls.push(call);
    const path = new URL(url).pathname;
    const list = routes[path];
    if (!list) return Promise.resolve(new Response("not found", { status: 404 }));
    const i = counters[path] ?? 0;
    counters[path] = i + 1;
    const handler = list[Math.min(i, list.length - 1)];
    return Promise.resolve(handler ? handler(call) : new Response("", { status: 500 }));
  };
  return { fetchFn, calls };
}

const json = (body: string, status = 200, headers: Record<string, string> = {}) => () => new Response(body, { status, headers: { "content-type": "application/json", ...headers } });
const token = (t = "tok-1", expiresIn = 5_000_000) => json(JSON.stringify({ access_token: t, expires_in: expiresIn, token_type: "bearer" }));

function client(routes: Record<string, ((call: Call) => Response)[]>, now = () => T0) {
  const fake = fakeTwitch({ "/oauth2/token": [token()], ...routes });
  return { helix: new HelixClient({ clientId: "cid", clientSecret: "secret", fetch: fake.fetchFn, now }), calls: fake.calls };
}

describe("HelixClient: auth", () => {
  it("gets an app token with the client credentials grant and sends it with the client id", async () => {
    const { helix, calls } = client({ "/helix/streams": [json(fixture("streams-live"))] });
    await helix.getStream("somechannel");
    expect(calls[0]).toMatchObject({ url: "https://id.twitch.tv/oauth2/token", method: "POST" });
    expect(new URLSearchParams(calls[0]?.body)).toEqual(new URLSearchParams({ client_id: "cid", client_secret: "secret", grant_type: "client_credentials" }));
    expect(calls[1]?.headers).toMatchObject({ authorization: "Bearer tok-1", "client-id": "cid" });
  });

  it("reuses the token, and fetches a new one shortly before it expires", async () => {
    let now = T0;
    const fake = fakeTwitch({ "/oauth2/token": [token("tok-1", 3600), token("tok-2", 3600)], "/helix/streams": [json(fixture("streams-live"))] });
    const helix = new HelixClient({ clientId: "cid", clientSecret: "secret", fetch: fake.fetchFn, now: () => now });
    await helix.getStream("a");
    await helix.getStream("a");
    expect(fake.calls.filter((c) => c.url.includes("oauth2"))).toHaveLength(1);
    now += 3600_000 - 30_000;
    await helix.getStream("a");
    expect(fake.calls.at(-1)?.headers.authorization).toBe("Bearer tok-2");
  });

  it("on 401 fetches a new token and retries once", async () => {
    const fake = fakeTwitch({
      "/oauth2/token": [token("tok-1"), token("tok-2")],
      "/helix/streams": [json('{"error":"Unauthorized","status":401,"message":"Invalid OAuth token"}', 401), json(fixture("streams-live"))],
    });
    const helix = new HelixClient({ clientId: "cid", clientSecret: "secret", fetch: fake.fetchFn, now: () => T0 });
    expect(await helix.getStream("a")).toMatchObject({ id: "40952121085" });
    expect(fake.calls.at(-1)?.headers.authorization).toBe("Bearer tok-2");
  });

  it("reports bad credentials as an auth error", async () => {
    const fake = fakeTwitch({ "/oauth2/token": [json('{"status":400,"message":"invalid client secret"}', 400)] });
    const helix = new HelixClient({ clientId: "cid", clientSecret: "bad", fetch: fake.fetchFn, now: () => T0 });
    await expect(helix.getStream("a")).rejects.toMatchObject({ kind: "auth" });
  });
});

describe("HelixClient: streams and videos", () => {
  it("returns the live stream", async () => {
    const { helix, calls } = client({ "/helix/streams": [json(fixture("streams-live"))] });
    expect(await helix.getStream("SomeChannel")).toEqual({ id: "40952121085", userId: "101051819", login: "somechannel", startedAt: Date.parse("2026-12-14T18:00:00Z") });
    expect(new URL(calls[1]?.url ?? "").searchParams.get("user_login")).toBe("somechannel");
  });

  it("returns null when the channel is offline", async () => {
    const { helix } = client({ "/helix/streams": [json('{"data":[],"pagination":{}}')] });
    expect(await helix.getStream("a")).toBeNull();
  });

  it("finds the archive of a stream by stream id", async () => {
    const { helix, calls } = client({ "/helix/videos": [json(fixture("videos-archive"))] });
    expect(await helix.findArchive("101051819", "40952121085")).toEqual({ id: "2222222222", durationSec: 9010, mutedSegments: null });
    const q = new URL(calls[1]?.url ?? "").searchParams;
    expect(Object.fromEntries(q)).toEqual({ user_id: "101051819", type: "archive", first: "20" });
  });

  it("returns null when no archive matches (VODs disabled, or not there yet)", async () => {
    const { helix } = client({ "/helix/videos": [json(fixture("videos-archive"))] });
    expect(await helix.findArchive("101051819", "999")).toBeNull();
  });

  it("rejects responses that don't match the documented shape", async () => {
    const { helix } = client({ "/helix/streams": [json('{"data":[{"id":5}]}')] });
    await expect(helix.getStream("a")).rejects.toMatchObject({ kind: "unexpected" });
  });
});

describe("HelixClient: limits and errors", () => {
  it("on 429 reports rate-limited with the reset time, and refuses calls until then", async () => {
    const reset = String(Math.floor(T0 / 1000) + 20);
    const { helix, calls } = client({ "/helix/streams": [json('{"status":429}', 429, { "ratelimit-limit": "800", "ratelimit-remaining": "0", "ratelimit-reset": reset })] });
    await expect(helix.getStream("a")).rejects.toMatchObject({ kind: "rate-limited", retryAt: Number(reset) * 1000 });
    await expect(helix.getStream("a")).rejects.toMatchObject({ kind: "rate-limited" });
    expect(calls.filter((c) => c.url.includes("/helix/"))).toHaveLength(1);
  });

  it("waits for the reset when the bucket is empty, without sending the request", async () => {
    const reset = String(Math.floor(T0 / 1000) + 5);
    const { helix, calls } = client({ "/helix/streams": [json(fixture("streams-live"), 200, { "ratelimit-remaining": "0", "ratelimit-reset": reset }), json(fixture("streams-live"))] });
    await helix.getStream("a");
    await expect(helix.getStream("a")).rejects.toMatchObject({ kind: "rate-limited" });
    expect(calls.filter((c) => c.url.includes("/helix/"))).toHaveLength(1);
  });

  it("reports server errors and network failures as unavailable", async () => {
    const { helix } = client({ "/helix/streams": [json("{}", 503)] });
    await expect(helix.getStream("a")).rejects.toBeInstanceOf(HelixError);
    await expect(helix.getStream("a")).rejects.toMatchObject({ kind: "unavailable" });
    const offline = new HelixClient({ clientId: "c", clientSecret: "s", fetch: () => Promise.reject(new TypeError("fetch failed")), now: () => T0 });
    await expect(offline.getStream("a")).rejects.toMatchObject({ kind: "unavailable" });
  });
});
