import { describe, expect, it } from "vitest";
import { openDatabase } from "../../src/app/db/database.js";
import { Repository } from "../../src/app/db/repository.js";
import { ServiceKeys, type KeyCheck } from "../../src/app/service-keys.js";

function setup(env: Record<string, string> = {}, answer: KeyCheck = "ok") {
  const repo = new Repository(openDatabase(":memory:"));
  const changes: unknown[] = [];
  const keys = new ServiceKeys({ env, repo, check: () => Promise.resolve(answer), onChange: (...c) => { changes.push(c); } });
  return { repo, keys, changes };
}
const pair = { id: "abc", secret: "def" };

describe("ServiceKeys", () => {
  it("stores keys from the settings page, per service, and forgets them", async () => {
    const { keys, changes } = setup();
    expect(keys.status("lastfm")).toEqual({ source: "unset" });
    expect(await keys.save("lastfm", pair)).toEqual({ ok: true });
    expect(keys.get("lastfm")).toEqual(pair);
    expect(keys.status("lastfm")).toEqual({ source: "stored" });
    expect(keys.get("twitch")).toBeUndefined();
    expect(keys.clear("lastfm")).toEqual({ ok: true });
    expect(keys.get("lastfm")).toBeUndefined();
    expect(changes).toEqual([["lastfm", undefined, pair], ["lastfm", pair, undefined]]);
  });

  it("uses the environment first, and won't save over it", async () => {
    const { keys, changes } = setup({ TWITCH_CLIENT_ID: " i ", TWITCH_CLIENT_SECRET: "s" });
    expect(keys.get("twitch")).toEqual({ id: "i", secret: "s" });
    expect(keys.status("twitch")).toEqual({ source: "env" });
    expect(await keys.save("twitch", pair)).toMatchObject({ ok: false });
    expect(keys.clear("twitch")).toMatchObject({ ok: false });
    expect(changes).toEqual([]);
  });

  it.each([
    [{ LASTFM_API_KEY: "k" }],
    [{ LASTFM_API_KEY: "your-lastfm-api-key", LASTFM_SHARED_SECRET: "your-lastfm-shared-secret" }],
    [{ LASTFM_API_KEY: "k", LASTFM_SHARED_SECRET: "" }],
  ])("ignores incomplete or placeholder environment keys (%j)", async (env) => {
    const { keys } = setup(env);
    expect(keys.get("lastfm")).toBeUndefined();
    await keys.save("lastfm", pair);
    expect(keys.get("lastfm")).toEqual(pair);
  });

  it("keeps the old keys when the service refuses the new ones", async () => {
    const { keys, changes } = setup({}, "refused");
    const r = await keys.save("lastfm", pair);
    expect(r).toMatchObject({ ok: false });
    expect(JSON.stringify(r)).not.toContain("def");
    expect(keys.get("lastfm")).toBeUndefined();
    expect(changes).toEqual([]);
  });

  it("saves with a note when the service can't be reached", async () => {
    const { keys } = setup({}, "unreachable");
    expect(await keys.save("twitch", pair)).toMatchObject({ ok: true, note: expect.stringMatching(/Twitch/) as string });
    expect(keys.get("twitch")).toEqual(pair);
  });
});
