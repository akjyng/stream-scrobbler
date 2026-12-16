import { describe, expect, it } from "vitest";
import { CaptureLoop, type CaptureConfig, type LoopDeps } from "../../../extension/src/lib/capture-loop.js";
import type { ClipVerdict, PcmClip } from "../../../extension/src/lib/upload.js";
import { fetchCaptureConfig, uploadClip } from "../../../extension/src/lib/upload.js";

const CONFIG: CaptureConfig = { sampleRate: 16000, channels: 1, clipLengthSec: 10, captureIntervalSec: 30 };

function harness(opts: { configs?: (CaptureConfig | ClipVerdict)[]; verdicts?: ClipVerdict[]; silent?: boolean[] } = {}) {
  let now = 1_000_000;
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let nextId = 0;
  const uploads: PcmClip[] = [];
  const statuses: string[] = [];
  const stops: string[] = [];
  const records: number[] = [];
  let configCall = 0;
  let verdictCall = 0;
  const deps: LoopDeps = {
    getConfig: () => Promise.resolve(opts.configs?.[Math.min(configCall++, opts.configs.length - 1)] ?? CONFIG),
    record: (seconds) => {
      records.push(seconds);
      const startedAt = now;
      now += seconds * 1000;
      const quiet = opts.silent?.[Math.min(records.length - 1, opts.silent.length - 1)] ?? false;
      return Promise.resolve({ channels: [new Float32Array(48000 * seconds).fill(quiet ? 0 : 0.1)], sampleRate: 48000, startedAt });
    },
    convert: (channels, fromRate, config) => Promise.resolve(new Int16Array(Math.round(((channels[0]?.length ?? 0) * config.sampleRate) / fromRate))),
    upload: (clip) => {
      uploads.push(clip);
      return Promise.resolve(opts.verdicts?.[Math.min(verdictCall++, opts.verdicts.length - 1)] ?? { kind: "ok", outcome: "no-match" });
    },
    status: (t) => statuses.push(t),
    stopped: (r) => stops.push(r),
    now: () => now,
    setTimer: (fn, ms) => {
      timers.push({ at: now + ms, fn, id: ++nextId });
      return nextId;
    },
    clearTimer: (id) => {
      const i = timers.findIndex((t) => t.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
  };
  /** Run due timers and let the loop's promises settle. */
  async function advanceTo(ms: number) {
    const target = now + ms;
    for (;;) {
      await new Promise((r) => setTimeout(r, 0));
      timers.sort((a, b) => a.at - b.at);
      const t = timers[0];
      if (!t || t.at > target) break;
      timers.shift();
      now = Math.max(now, t.at);
      t.fn();
    }
    await new Promise((r) => setTimeout(r, 0));
    now = Math.max(now, target);
  }
  return { loop: new CaptureLoop(deps), uploads, statuses, stops, records, advanceTo, timers, now: () => now };
}

describe("CaptureLoop", () => {
  it("records a clip right away, uploads it in the provider's format and repeats every interval", async () => {
    const h = harness();
    h.loop.start();
    await h.advanceTo(0);
    expect(h.uploads).toHaveLength(1);
    expect(h.uploads[0]).toMatchObject({ sampleRate: 16000, channels: 1, capturedAt: 1_000_000 });
    expect(h.uploads[0]?.pcm.length).toBe(160_000);
    await h.advanceTo(19_000);
    expect(h.uploads).toHaveLength(1);
    await h.advanceTo(1_000);
    expect(h.uploads).toHaveLength(2);
    expect(h.uploads[1]?.capturedAt).toBe(1_030_000);
  });

  it("waits and reports when no provider is active, without recording", async () => {
    const h = harness({ configs: [{ kind: "wait", until: undefined, detail: "no recognition provider is active in the app" }, CONFIG] });
    h.loop.start();
    await h.advanceTo(0);
    expect(h.records).toEqual([]);
    expect(h.statuses.at(-1)).toBe("waiting: no recognition provider is active in the app");
    await h.advanceTo(60_000);
    expect(h.uploads).toHaveLength(1);
  });

  it("stops and reports on a fatal verdict", async () => {
    const h = harness({ verdicts: [{ kind: "fatal", detail: "missing or wrong pairing token" }] });
    h.loop.start();
    await h.advanceTo(0);
    expect(h.stops).toEqual(["missing or wrong pairing token"]);
    expect(h.timers).toHaveLength(0);
    expect(h.loop.running).toBe(false);
  });

  it("backs off on repeated failures and resets after a success", async () => {
    const h = harness({ verdicts: [{ kind: "retry", detail: "can't reach the app" }, { kind: "retry", detail: "x" }, { kind: "ok", outcome: "no-match" }] });
    h.loop.start();
    await h.advanceTo(0);
    expect(h.timers[0]?.at).toBe(h.now() + 30_000);
    await h.advanceTo(30_000);
    expect(h.timers[0]?.at).toBe(h.now() + 60_000);
    await h.advanceTo(60_000);
    expect(h.timers[0]?.at).toBe(h.now() + 20_000);
  });

  it("describes results in the status", async () => {
    const h = harness({ verdicts: [{ kind: "ok", outcome: "match", label: "A – T (unconfirmed)" }, { kind: "ok", outcome: "error", label: "transient: blip" }, { kind: "wait", until: undefined, detail: "paused: quota" }] });
    h.loop.start();
    await h.advanceTo(0);
    await h.advanceTo(20_000);
    await h.advanceTo(20_000);
    expect(h.statuses).toEqual(["heard A – T (unconfirmed)", "provider error: transient: blip", "waiting: paused: quota"]);
  });

  it("doesn't upload a silent clip, says why, and tries again after the normal interval", async () => {
    const h = harness({ silent: [true, false] });
    h.loop.start();
    await h.advanceTo(0);
    expect(h.uploads).toHaveLength(0);
    expect(h.statuses.at(-1)).toMatch(/silent/);
    expect(h.timers[0]?.at).toBe(h.now() + 20_000);
    await h.advanceTo(20_000);
    expect(h.uploads).toHaveLength(1);
  });

  it("stop() cancels the next clip and discards a clip still being recorded", async () => {
    const h = harness();
    h.loop.start();
    await h.advanceTo(0);
    h.loop.stop();
    await h.advanceTo(120_000);
    expect(h.uploads).toHaveLength(1);
    expect(h.timers).toHaveLength(0);
  });
});

describe("fetchCaptureConfig / uploadClip", () => {
  const respond = (status: number, body: unknown) => () => Promise.resolve(new Response(JSON.stringify(body), { status }));

  it("returns the config, or a verdict for 409, 401 and network errors", async () => {
    expect(await fetchCaptureConfig("http://127.0.0.1:8790", "t", respond(200, CONFIG))).toEqual(CONFIG);
    expect(await fetchCaptureConfig("http://127.0.0.1:8790", "t", respond(409, {}))).toMatchObject({ kind: "wait" });
    expect(await fetchCaptureConfig("http://127.0.0.1:8790", "t", respond(401, {}))).toMatchObject({ kind: "fatal" });
    expect(await fetchCaptureConfig("http://127.0.0.1:8790", "t", respond(500, {}))).toMatchObject({ kind: "retry" });
    expect(await fetchCaptureConfig("http://127.0.0.1:8790", "t", () => Promise.reject(new TypeError("x")))).toMatchObject({ kind: "retry", detail: expect.stringContaining("running") as string });
  });

  it("waits while a channel it started on by itself is offline", async () => {
    const urls: string[] = [];
    const answer = (live?: boolean): typeof fetch => (input) => {
      urls.push(input instanceof Request ? input.url : input.toString());
      return Promise.resolve(new Response(JSON.stringify({ ...CONFIG, ...(live !== undefined && { live }) })));
    };
    expect(await fetchCaptureConfig("http://127.0.0.1:8790", "t", answer(false), "chan")).toMatchObject({ kind: "wait", detail: "chan is offline" });
    expect(urls[0]).toBe("http://127.0.0.1:8790/api/capture-config?channel=chan");
    expect(await fetchCaptureConfig("http://127.0.0.1:8790", "t", answer(true), "chan")).toMatchObject(CONFIG);
    expect(await fetchCaptureConfig("http://127.0.0.1:8790", "t", answer(), "chan")).toMatchObject(CONFIG);
  });

  it("rejects a config that doesn't look right", async () => {
    expect(await fetchCaptureConfig("http://127.0.0.1:8790", "t", respond(200, { sampleRate: "x" }))).toMatchObject({ kind: "retry" });
  });

  it("posts a clip and interprets the answer", async () => {
    const seen: { url: string; headers: unknown }[] = [];
    const fetchFn: typeof fetch = (input, init) => {
      seen.push({ url: input instanceof Request ? input.url : input.toString(), headers: init?.headers });
      return Promise.resolve(new Response(JSON.stringify({ outcome: "no-match" }), { status: 200 }));
    };
    const clip = { pcm: new Int16Array(4), sampleRate: 16000, channels: 1 as const, capturedAt: 5 };
    expect(await uploadClip({ appUrl: "http://127.0.0.1:8790", token: "t", clip, channel: "c" }, fetchFn)).toEqual({ kind: "ok", outcome: "no-match" });
    expect(seen[0]).toMatchObject({ url: "http://127.0.0.1:8790/api/clips", headers: { "x-channel": "c" } });
    expect(await uploadClip({ appUrl: "http://127.0.0.1:8790", token: "t", clip }, () => Promise.reject(new TypeError("x")))).toMatchObject({ kind: "retry" });
  });
});
