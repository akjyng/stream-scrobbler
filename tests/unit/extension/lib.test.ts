import { describe, expect, it } from "vitest";
import { channelFromUrl } from "../../../extension/src/lib/channel.js";
import { floatToInt16, interleave, isSilent, rmsLevel, takeFrames } from "../../../extension/src/lib/pcm.js";
import { buildClipRequest, interpretClipResponse, nextCaptureDelayMs } from "../../../extension/src/lib/upload.js";

describe("channelFromUrl", () => {
  it.each([
    ["https://www.twitch.tv/somechannel", "somechannel"],
    ["https://twitch.tv/SomeChannel?referrer=raid", "somechannel"],
    ["https://www.twitch.tv/somechannel/", "somechannel"],
    ["https://m.twitch.tv/somechannel", "somechannel"],
    ["https://player.twitch.tv/?channel=somechannel&parent=example.com", "somechannel"],
    ["https://www.twitch.tv/popout/somechannel/chat", undefined],
    ["https://www.twitch.tv/directory/category/music", undefined],
    ["https://www.twitch.tv/videos/123456", undefined],
    ["https://www.twitch.tv/somechannel/videos", undefined],
    ["https://www.twitch.tv/", undefined],
    ["https://www.youtube.com/watch?v=x", undefined],
    ["https://evil-twitch.tv/somechannel", undefined],
    ["not a url", undefined],
  ])("%s → %s", (url, expected) => {
    expect(channelFromUrl(url)).toBe(expected);
  });
});

describe("floatToInt16", () => {
  it("scales, rounds and clips", () => {
    expect(Array.from(floatToInt16(new Float32Array([0, 0.5, -0.5, 1, -1, 1.5, -1.5, Number.NaN])))).toEqual([
      0, 16384, -16384, 32767, -32768, 32767, -32768, 0,
    ]);
  });
});

describe("takeFrames", () => {
  it("concatenates chunks and returns the requested number of frames per channel", () => {
    const chunks = [[new Float32Array([1, 2]), new Float32Array([5, 6])], [new Float32Array([3, 4]), new Float32Array([7, 8])]];
    expect(takeFrames(chunks, 3).map((c) => Array.from(c))).toEqual([[1, 2, 3], [5, 6, 7]]);
  });

  it("returns what there is when short", () => {
    expect(takeFrames([[new Float32Array([1])]], 4).map((c) => Array.from(c))).toEqual([[1]]);
  });
});

describe("buildClipRequest", () => {
  it("builds the upload with headers and little-endian body", () => {
    const req = buildClipRequest({
      appUrl: "http://127.0.0.1:8790/", token: "tok",
      clip: { pcm: new Int16Array([1, -2]), sampleRate: 16000, channels: 1, capturedAt: 1234 }, channel: "chan",
    });
    expect(req.url).toBe("http://127.0.0.1:8790/api/clips");
    expect(req.init.method).toBe("POST");
    expect(req.init.headers).toEqual({
      "content-type": "application/octet-stream", "x-scrobbler-token": "tok", "x-captured-at": "1234",
      "x-sample-rate": "16000", "x-channels": "1", "x-channel": "chan",
    });
    expect(Array.from(new Uint8Array(req.init.body))).toEqual([1, 0, 0xfe, 0xff]);
  });

  it("omits the channel header when unknown", () => {
    const req = buildClipRequest({ appUrl: "http://127.0.0.1:8790", token: "t", clip: { pcm: new Int16Array(2), sampleRate: 16000, channels: 1, capturedAt: 1 } });
    expect(req.init.headers).not.toHaveProperty("x-channel");
  });
});

describe("interpretClipResponse", () => {
  it.each([
    [200, { outcome: "match", play: { artist: "A", title: "T", confirmed: true } }, { kind: "ok", outcome: "match", label: "A – T" }],
    [200, { outcome: "match", play: { artist: "A", title: "T", confirmed: false } }, { kind: "ok", outcome: "match", label: "A – T (unconfirmed)" }],
    [200, { outcome: "match", nextClipAt: 9000, play: { artist: "A", title: "T", confirmed: true } }, { kind: "ok", outcome: "match", label: "A – T", nextAt: 9000 }],
    [200, { outcome: "no-match" }, { kind: "ok", outcome: "no-match" }],
    [200, { outcome: "no-match", stream: "offline" }, { kind: "ok", outcome: "no-match", label: "channel appears offline" }],
    [200, { outcome: "skipped", detail: "paused: quota", retryAt: 5000 }, { kind: "wait", until: 5000, detail: "paused: quota" }],
    [200, { outcome: "skipped", detail: "no-provider: none" }, { kind: "wait", until: undefined, detail: "no-provider: none" }],
    [200, { outcome: "error", detail: "transient: blip" }, { kind: "ok", outcome: "error", label: "transient: blip" }],
    [401, { error: "missing or wrong pairing token" }, { kind: "fatal", detail: "missing or wrong pairing token" }],
    [403, { error: "origin not allowed" }, { kind: "fatal", detail: "origin not allowed" }],
    [400, { error: "bad" }, { kind: "retry", detail: "HTTP 400: bad" }],
    [500, "x", { kind: "retry", detail: "HTTP 500" }],
  ])("HTTP %i %j", (status, body, expected) => {
    expect(interpretClipResponse(status, body)).toEqual(expected);
  });
});

describe("nextCaptureDelayMs", () => {
  const now = 100_000;
  it("waits the interval minus the clip length after a normal clip", () => {
    expect(nextCaptureDelayMs({ kind: "ok", outcome: "no-match" }, { intervalSec: 30, clipLengthSec: 10, now, failures: 0 })).toBe(20_000);
  });
  it("waits longer when the app says the next clip isn't needed yet, within limits", () => {
    const d = (nextAt: number) => nextCaptureDelayMs({ kind: "ok", outcome: "match", nextAt }, { intervalSec: 30, clipLengthSec: 10, now, failures: 0 });
    expect(d(now + 65_000)).toBe(65_000);
    expect(d(now - 1)).toBe(20_000);
    expect(d(now + 86_400_000)).toBe(300_000);
  });
  it("waits until retryAt when told to wait, at least 5 s", () => {
    expect(nextCaptureDelayMs({ kind: "wait", until: now + 60_000, detail: "" }, { intervalSec: 30, clipLengthSec: 10, now, failures: 0 })).toBe(60_000);
    expect(nextCaptureDelayMs({ kind: "wait", until: now - 1, detail: "" }, { intervalSec: 30, clipLengthSec: 10, now, failures: 0 })).toBe(5_000);
  });
  it("waits a minute when told to wait without a time", () => {
    expect(nextCaptureDelayMs({ kind: "wait", until: undefined, detail: "" }, { intervalSec: 30, clipLengthSec: 10, now, failures: 0 })).toBe(60_000);
  });
  it("backs off on repeated failures, capped at 5 minutes", () => {
    const d = (failures: number) => nextCaptureDelayMs({ kind: "retry", detail: "" }, { intervalSec: 30, clipLengthSec: 10, now, failures });
    expect(d(1)).toBe(30_000);
    expect(d(2)).toBe(60_000);
    expect(d(10)).toBe(300_000);
  });
});

describe("interleave", () => {
  it("interleaves stereo and passes mono through", () => {
    expect(Array.from(interleave([new Float32Array([1, 2]), new Float32Array([3, 4])]))).toEqual([1, 3, 2, 4]);
    const mono = new Float32Array([1, 2]);
    expect(interleave([mono])).toBe(mono);
  });
});

describe("rmsLevel / isSilent", () => {
  it("measures the RMS level over all channels", () => {
    expect(rmsLevel([new Float32Array([0.5, -0.5]), new Float32Array([0.5, -0.5])])).toBeCloseTo(0.5);
    expect(rmsLevel([])).toBe(0);
  });
  it("treats digital silence and very quiet audio (below -60 dBFS) as silent", () => {
    expect(isSilent([new Float32Array(1000)])).toBe(true);
    expect(isSilent([new Float32Array(1000).fill(0.0005)])).toBe(true);
    expect(isSilent([new Float32Array(1000).fill(0.01)])).toBe(false);
  });
});
