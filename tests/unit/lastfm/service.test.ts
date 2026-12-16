import { describe, expect, it } from "vitest";
import { openDatabase } from "../../../src/app/db/database.js";
import { Repository } from "../../../src/app/db/repository.js";
import { LastfmError } from "../../../src/app/lastfm/client.js";
import { LastfmService, type LastfmApi } from "../../../src/app/lastfm/service.js";
import type { ScrobbleItem, ScrobbleOutcome } from "../../../src/core/lastfm.js";
import type { Play } from "../../../src/core/plays.js";

const T0 = Date.UTC(2026, 11, 14, 20, 0, 0);

function play(id: string, startOffsetMin: number, overrides: Partial<Play> = {}): Play {
  const start = T0 + startOffsetMin * 60_000;
  return {
    id, songKey: `t:${id}`, providerId: "fake",
    track: { artist: `Artist ${id}`, title: `Song ${id}`, album: "Album", durationSec: 200 },
    observationIds: ["o1", "o2"], impliedStarts: [start], estimatedStart: start, startApproximate: false,
    detectedAt: start + 30_000, heardFrom: start + 10_000, heardUntil: start + 190_000, lastMatchAt: start + 180_000,
    confirmed: true, closed: true, ignoreDuration: false, ...overrides,
  };
}

type Step = ScrobbleOutcome["outcome"] | { ignored: number } | LastfmError;

class FakeApi implements LastfmApi {
  sessions: { token: string }[] = [];
  batches: { sk: string; items: ScrobbleItem[] }[] = [];
  /** One entry per scrobble call: an error, or a per-item outcome rule. */
  script: (LastfmError | ((it: ScrobbleItem) => Step))[] = [];
  sessionResult: { name: string; key: string } | LastfmError = { name: "listener", key: "SK" };
  authUrl(cb: string) {
    return `https://www.last.fm/api/auth/?api_key=K&cb=${encodeURIComponent(cb)}`;
  }
  getSession(token: string) {
    this.sessions.push({ token });
    return this.sessionResult instanceof LastfmError ? Promise.reject(this.sessionResult) : Promise.resolve(this.sessionResult);
  }
  scrobble(sk: string, items: readonly ScrobbleItem[]): Promise<ScrobbleOutcome[]> {
    this.batches.push({ sk, items: [...items] });
    const step = this.script.shift() ?? (() => "accepted" as const);
    if (step instanceof LastfmError) return Promise.reject(step);
    return Promise.resolve(
      items.map((it): ScrobbleOutcome => {
        const s = step(it);
        if (s instanceof LastfmError) throw s;
        if (typeof s === "object") return { id: it.id, outcome: "ignored", code: s.ignored, reason: `ignored ${String(s.ignored)}`, retry: s.ignored === 5 };
        return s === "accepted" ? { id: it.id, outcome: "accepted" } : s === "unknown" ? { id: it.id, outcome: "unknown" } : { id: it.id, outcome: "unknown" };
      }),
    );
  }
}

function setup(opts: { configured?: boolean; connected?: boolean; now?: number } = {}) {
  let now = opts.now ?? T0 + 3600_000;
  const clock = { get: () => now, advance: (ms: number) => { now += ms; } };
  const repo = new Repository(openDatabase(":memory:"), clock.get);
  const api = new FakeApi();
  let n = 0;
  const service = new LastfmService({ repo, api: opts.configured === false ? undefined : api, now: clock.get, newState: () => `state${String(++n)}` });
  if (opts.connected !== false) repo.setKv("lastfm.session", JSON.stringify({ name: "listener", key: "SK" }));
  return { repo, api, service, clock };
}

function approve(repo: Repository, ...plays: Play[]) {
  for (const p of plays) {
    repo.upsertPlay(p, {});
    repo.setReviewStatus(p.id, "approved", ["pending"]);
  }
}

describe("LastfmService: connecting", () => {
  it("reports when Last.fm isn't configured", async () => {
    const { service } = setup({ configured: false, connected: false });
    expect(service.status()).toMatchObject({ configured: false, connected: false });
    expect(() => service.startAuth("http://127.0.0.1:8790")).toThrow(/not configured/);
    expect((await service.scrobbleApproved()).error).toMatch(/not configured/);
  });

  it("connects through the web auth flow with a one-time state", async () => {
    const { service, api, repo } = setup({ connected: false });
    const url = new URL(service.startAuth("http://127.0.0.1:8790"));
    expect(decodeURIComponent(url.searchParams.get("cb") ?? "")).toBe("http://127.0.0.1:8790/lastfm/callback?state=state1");
    expect(await service.completeAuth("wrong", "TOKEN")).toMatchObject({ ok: false });
    expect(api.sessions).toEqual([]);
    expect(await service.completeAuth("state1", "TOKEN")).toEqual({ ok: true, user: "listener" });
    expect(api.sessions).toEqual([{ token: "TOKEN" }]);
    expect(service.status()).toMatchObject({ connected: true, user: "listener", needsReconnect: false });
    expect(await service.completeAuth("state1", "TOKEN")).toMatchObject({ ok: false });
    expect(repo.getKv("lastfm.session")).toContain("SK");
  });

  it("refuses a state older than 10 minutes", async () => {
    const { service, clock } = setup({ connected: false });
    service.startAuth("http://127.0.0.1:8790");
    clock.advance(11 * 60_000);
    expect(await service.completeAuth("state1", "TOKEN")).toMatchObject({ ok: false, error: expect.stringMatching(/expired/) as string });
  });

  it("reports a failed session request", async () => {
    const { service, api } = setup({ connected: false });
    api.sessionResult = new LastfmError("session", "Last.fm error 14: Unauthorized Token", 14);
    service.startAuth("http://127.0.0.1:8790");
    expect(await service.completeAuth("state1", "TOKEN")).toEqual({ ok: false, error: "Last.fm error 14: Unauthorized Token" });
    expect(service.status().connected).toBe(false);
  });

  it("disconnects", () => {
    const { service } = setup();
    service.disconnect();
    expect(service.status()).toMatchObject({ connected: false, user: null });
  });
});

describe("LastfmService: scrobbling approved plays", () => {
  it("sends eligible approved plays with their start time and marks them scrobbled", async () => {
    const { service, api, repo } = setup();
    approve(repo, play("a", 0), play("b", 4));
    repo.upsertPlay(play("pending", 8), {});
    const run = await service.scrobbleApproved();
    expect(run).toMatchObject({ sent: 2, scrobbled: 2, rejected: 0, failed: 0, waiting: 0, skipped: [] });
    expect(api.batches).toHaveLength(1);
    expect(api.batches[0]?.sk).toBe("SK");
    expect(api.batches[0]?.items).toEqual([
      { id: "a", artist: "Artist a", title: "Song a", album: "Album", durationSec: 200, startedAt: T0 },
      { id: "b", artist: "Artist b", title: "Song b", album: "Album", durationSec: 200, startedAt: T0 + 4 * 60_000 },
    ]);
    expect(repo.getPlay("a")).toMatchObject({ reviewStatus: "scrobbled", scrobbledAt: expect.any(Number) as number });
    expect(repo.getPlay("pending")?.reviewStatus).toBe("pending");
  });

  it("never sends a play twice", async () => {
    const { service, api, repo } = setup();
    approve(repo, play("a", 0));
    await service.scrobbleApproved();
    const again = await service.scrobbleApproved();
    expect(again.sent).toBe(0);
    expect(api.batches).toHaveLength(1);
  });

  it("sends edited values", async () => {
    const { service, api, repo } = setup();
    approve(repo, play("a", 0));
    repo.editPlay("a", { artist: "Fixed", album: null, estimatedStart: T0 + 5000 });
    await service.scrobbleApproved();
    expect(api.batches[0]?.items[0]).toEqual({ id: "a", artist: "Fixed", title: "Song a", durationSec: 200, startedAt: T0 + 5000 });
  });

  it("skips ineligible plays, leaving them approved, and says why", async () => {
    const { service, api, repo } = setup();
    approve(repo, play("short", 0, { heardUntil: T0 + 60_000 }), play("ok", 4));
    const run = await service.scrobbleApproved();
    expect(run.skipped).toEqual([{ id: "short", reason: expect.stringContaining("needs 100 s") as string }]);
    expect(api.batches[0]?.items.map((i) => i.id)).toEqual(["ok"]);
    expect(repo.getPlay("short")?.reviewStatus).toBe("approved");
  });

  it("splits more than 50 plays into batches", async () => {
    const { service, api, repo } = setup({ now: T0 + 2 * 24 * 3600_000 });
    approve(repo, ...Array.from({ length: 51 }, (_, i) => play(`p${String(i)}`, i * 4)));
    expect((await service.scrobbleApproved()).scrobbled).toBe(51);
    expect(api.batches.map((b) => b.items.length)).toEqual([50, 1]);
  });

  it("marks ignored plays rejected with the reason; the daily limit keeps them approved and waits", async () => {
    const { service, api, repo } = setup();
    approve(repo, play("a", 0), play("b", 4), play("c", 8));
    api.script.push((it) => (it.id === "a" ? { ignored: 1 } : it.id === "b" ? { ignored: 5 } : "accepted"));
    const run = await service.scrobbleApproved();
    expect(run).toMatchObject({ scrobbled: 1, rejected: 1, waiting: 1 });
    expect(repo.getPlay("a")).toMatchObject({ reviewStatus: "rejected", reviewNote: "ignored 1" });
    expect(repo.getPlay("b")).toMatchObject({ reviewStatus: "approved", reviewNote: "ignored 5" });
    expect(service.status().blockedUntil).toBeGreaterThan(T0 + 3600_000);
  });

  it("marks plays failed when the response can't be matched, so they're never re-sent automatically", async () => {
    const { service, api, repo } = setup();
    approve(repo, play("a", 0));
    api.script.push(() => "unknown");
    expect((await service.scrobbleApproved()).failed).toBe(1);
    expect(repo.getPlay("a")).toMatchObject({ reviewStatus: "failed", reviewNote: expect.stringContaining("check your Last.fm profile") as string });
  });

  it("on an invalid session, disconnects, asks to reconnect and keeps plays approved", async () => {
    const { service, api, repo } = setup();
    approve(repo, play("a", 0));
    api.script.push(new LastfmError("session", "Last.fm error 9: Invalid session key", 9));
    const run = await service.scrobbleApproved();
    expect(run.error).toMatch(/reconnect/i);
    expect(service.status()).toMatchObject({ connected: false, needsReconnect: true });
    expect(repo.getPlay("a")?.reviewStatus).toBe("approved");
  });

  it("backs off after a transient error, doubling, and resets after success", async () => {
    const { service, api, repo, clock } = setup();
    approve(repo, play("a", 0));
    api.script.push(new LastfmError("transient", "Last.fm error 16: busy", 16), new LastfmError("rate-limited", "Last.fm error 29", 29));
    const first = await service.scrobbleApproved();
    expect(first.error).toMatch(/busy/);
    const until1 = service.status().blockedUntil ?? 0;
    expect(until1 - clock.get()).toBe(60_000);
    expect((await service.scrobbleApproved()).error).toMatch(/try again after/);
    expect(api.batches).toHaveLength(1);
    clock.advance(61_000);
    await service.scrobbleApproved();
    expect((service.status().blockedUntil ?? 0) - clock.get()).toBe(120_000);
    clock.advance(121_000);
    expect((await service.scrobbleApproved()).scrobbled).toBe(1);
    expect(service.status().blockedUntil).toBeNull();
    expect(repo.getPlay("a")?.reviewStatus).toBe("scrobbled");
  });

  it("retries a refused batch one play at a time, failing only the bad one", async () => {
    const { service, api, repo } = setup();
    approve(repo, play("a", 0), play("b", 4));
    api.script.push(new LastfmError("rejected", "Last.fm error 6: Invalid parameters", 6), () => "accepted", new LastfmError("rejected", "Last.fm error 6: Invalid parameters", 6));
    const run = await service.scrobbleApproved();
    expect(run).toMatchObject({ scrobbled: 1, failed: 1 });
    expect(repo.getPlay("a")?.reviewStatus).toBe("scrobbled");
    expect(repo.getPlay("b")).toMatchObject({ reviewStatus: "failed", reviewNote: "Last.fm error 6: Invalid parameters" });
  });

  it("does not run two passes at once", async () => {
    const { service, api, repo } = setup();
    approve(repo, play("a", 0));
    const [r1, r2] = await Promise.all([service.scrobbleApproved(), service.scrobbleApproved()]);
    expect(r1).toBe(r2);
    expect(api.batches).toHaveLength(1);
  });

  it("after a crash mid-send, marks the plays that were being sent as failed (never re-sent blindly)", () => {
    const { repo, api } = setup();
    approve(repo, play("a", 0), play("b", 4));
    repo.setKv("lastfm.sending", JSON.stringify(["a"]));
    const service = new LastfmService({ repo, api, now: () => T0 + 3600_000 });
    expect(service.status().connected).toBe(true);
    expect(repo.getPlay("a")).toMatchObject({ reviewStatus: "failed", reviewNote: expect.stringContaining("check your Last.fm profile") as string });
    expect(repo.getPlay("b")?.reviewStatus).toBe("approved");
    expect(repo.getKv("lastfm.sending")).toBe("[]");
  });
});

describe("LastfmService: scrobbling approved plays by itself", () => {
  const MIN = 60_000;
  const sentIds = (api: FakeApi) => api.batches.flatMap((b) => b.items.map((i) => i.id));

  it("sends an approved play a minute after first seeing it, not before", async () => {
    const { repo, api, service, clock } = setup();
    approve(repo, play("a", 0));
    await service.autoScrobble();
    clock.advance(MIN - 1);
    await service.autoScrobble();
    expect(sentIds(api)).toEqual([]);
    clock.advance(1);
    await service.autoScrobble();
    await service.autoScrobble();
    expect(sentIds(api)).toEqual(["a"]);
    expect(repo.getPlay("a")?.reviewStatus).toBe("scrobbled");
  });

  it("starts the minute again after an edit, and forgets a play that was unapproved", async () => {
    const { repo, api, service, clock } = setup();
    approve(repo, play("a", 0), play("b", 10));
    await service.autoScrobble();
    clock.advance(MIN - 1);
    repo.editPlay("a", { title: "Corrected" }, []);
    repo.setReviewStatus("b", "pending", ["approved"]);
    await service.autoScrobble();
    repo.setReviewStatus("b", "approved", ["pending"]);
    clock.advance(MIN - 1);
    await service.autoScrobble();
    expect(sentIds(api)).toEqual([]);
    clock.advance(1);
    await service.autoScrobble();
    expect(api.batches.flatMap((b) => b.items.map((i) => i.title))).toEqual(["Corrected"]);
  });

  it("leaves alone plays that aren't approved, can't be scrobbled or are still playing", async () => {
    const { repo, api, service, clock } = setup();
    repo.upsertPlay(play("pending", 0), {});
    approve(repo, play("short", 10, { heardUntil: T0 + 10 * MIN + 20_000 }), play("playing", 20, { closed: false }));
    await service.autoScrobble();
    clock.advance(MIN);
    await service.autoScrobble();
    expect(api.batches).toEqual([]);
    expect(service.status().lastRun).toBeNull();
    repo.upsertPlay(play("playing", 20), {});
    await service.autoScrobble();
    clock.advance(MIN);
    await service.autoScrobble();
    expect(sentIds(api)).toEqual(["playing"]);
  });

  it("does nothing while disconnected or waiting after an error", async () => {
    const off = setup({ connected: false });
    approve(off.repo, play("a", 0));
    await off.service.autoScrobble();
    off.clock.advance(MIN);
    await off.service.autoScrobble();
    expect(off.service.status().lastRun).toBeNull();

    const { repo, api, service, clock } = setup();
    api.script = [new LastfmError("transient", "offline", 11)];
    approve(repo, play("a", 0));
    await service.autoScrobble();
    clock.advance(MIN);
    await service.autoScrobble();
    await service.autoScrobble();
    expect(api.batches).toHaveLength(1);
    clock.advance(2 * MIN);
    await service.autoScrobble();
    expect(api.batches).toHaveLength(2);
    expect(repo.getPlay("a")?.reviewStatus).toBe("scrobbled");
  });

  it("doesn't keep retrying an error that needs the user", async () => {
    const { repo, api, service, clock } = setup();
    api.script = [new LastfmError("config", "bad key", 10)];
    approve(repo, play("a", 0));
    await service.autoScrobble();
    clock.advance(MIN);
    await service.autoScrobble();
    clock.advance(10 * MIN);
    await service.autoScrobble();
    expect(api.batches).toHaveLength(1);
  });

  it("carries on at once after reconnecting", async () => {
    const { repo, api, service, clock } = setup();
    api.script = [new LastfmError("session", "expired", 9)];
    approve(repo, play("a", 0));
    await service.autoScrobble();
    clock.advance(MIN);
    await service.autoScrobble();
    expect(service.status().needsReconnect).toBe(true);
    service.startAuth("http://127.0.0.1:8790");
    await service.completeAuth("state1", "TOKEN");
    await service.autoScrobble();
    expect(repo.getPlay("a")?.reviewStatus).toBe("scrobbled");
  });

  it("lets the button send everything, even during an automatic pass, without sending twice", async () => {
    const { repo, api, service, clock } = setup();
    approve(repo, play("a", 0));
    await service.autoScrobble();
    clock.advance(MIN);
    approve(repo, play("b", 10));
    const auto = service.autoScrobble();
    const run = await service.scrobbleApproved();
    await auto;
    expect(run.scrobbled).toBe(1);
    expect(sentIds(api)).toEqual(["a", "b"]);
  });
});
