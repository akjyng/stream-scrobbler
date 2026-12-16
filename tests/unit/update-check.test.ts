import { describe, expect, it } from "vitest";
import { isNewer, UpdateCheck } from "../../src/app/update-check.js";

describe("isNewer", () => {
  it.each([
    ["v0.3.0", "0.2.0", true], ["0.2.1", "0.2.0", true], ["v0.10.0", "0.9.9", true], ["v1.0.0", "0.9.9", true],
    ["v0.2.0", "0.2.0", false], ["v0.1.9", "0.2.0", false], ["v0.2.9", "1.0.0", false],
    ["v0.3.0-beta.1", "0.2.0", false], ["nightly", "0.2.0", false],
  ])("%s over %s: %s", (tag, current, expected) => {
    expect(isNewer(tag, current)).toBe(expected);
  });
});

function setup(respond: () => Response) {
  const state = { now: 1_000_000, enabled: true, asked: 0, respond };
  const check = new UpdateCheck({
    current: "0.2.0", now: () => state.now, enabled: () => state.enabled,
    fetch: () => { state.asked++; return Promise.resolve(state.respond()); },
  });
  return { state, check };
}
const release = (tag: string) => () => new Response(JSON.stringify({ tag_name: tag, html_url: "https://evil.example" }));
const HOUR = 3_600_000;

describe("UpdateCheck", () => {
  it("finds a newer release, asking once a day", async () => {
    const { state, check } = setup(release("v0.3.0"));
    expect(check.status().latest).toBeNull();
    await Promise.all([check.tick(), check.tick()]);
    expect(check.status()).toEqual({ current: "0.2.0", latest: "0.3.0", url: "https://github.com/akjyng/stream-scrobbler/releases/latest" });
    state.now += 23 * HOUR;
    await check.tick();
    expect(state.asked).toBe(1);
    state.now += 2 * HOUR;
    await check.tick();
    expect(state.asked).toBe(2);
  });

  it("says nothing when there is no release, or only this one", async () => {
    for (const respond of [() => new Response("{}", { status: 404 }), release("v0.2.0")]) {
      const { check } = setup(respond);
      await check.tick();
      expect(check.status().latest).toBeNull();
    }
  });

  it("tries again an hour after an error", async () => {
    const { state, check } = setup(() => new Response("", { status: 500 }));
    await check.tick();
    state.respond = release("v0.3.0");
    await check.tick();
    expect(state.asked).toBe(1);
    state.now += HOUR;
    await check.tick();
    expect(check.status().latest).toBe("0.3.0");
  });

  it("doesn't ask or tell when turned off", async () => {
    const { state, check } = setup(release("v0.3.0"));
    state.enabled = false;
    await check.tick();
    expect(state.asked).toBe(0);
    state.enabled = true;
    await check.tick();
    state.enabled = false;
    expect(check.status().latest).toBeNull();
  });
});
