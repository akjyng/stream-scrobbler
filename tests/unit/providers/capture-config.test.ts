import { describe, expect, it } from "vitest";
import { deriveCaptureConfig } from "../../../src/app/providers/capture-config.js";

const audio = { sampleRate: 44100, channels: 1 as const, clipLengthSec: { min: 5, max: 12, default: 10 } };
const limits = { minIntervalSec: 15, billing: "per-request" as const };

describe("deriveCaptureConfig", () => {
  it("uses the provider's format and the user's interval and clip length", () => {
    expect(deriveCaptureConfig({ audio, limits }, { captureIntervalSec: 30, clipLengthSec: 8 })).toEqual({
      sampleRate: 44100, channels: 1, clipLengthSec: 8, captureIntervalSec: 30,
    });
  });

  it("uses the provider's default clip length when the user has none", () => {
    expect(deriveCaptureConfig({ audio, limits }, { captureIntervalSec: 30 }).clipLengthSec).toBe(10);
  });

  it("clamps the clip length to the provider's range", () => {
    expect(deriveCaptureConfig({ audio, limits }, { captureIntervalSec: 30, clipLengthSec: 30 }).clipLengthSec).toBe(12);
    expect(deriveCaptureConfig({ audio, limits }, { captureIntervalSec: 30, clipLengthSec: 1 }).clipLengthSec).toBe(5);
  });

  it("never samples more often than the provider allows", () => {
    expect(deriveCaptureConfig({ audio, limits }, { captureIntervalSec: 5 }).captureIntervalSec).toBe(15);
  });

  it("never overlaps clips: the interval is at least the clip length", () => {
    const free = { minIntervalSec: 0, billing: "free" as const };
    expect(deriveCaptureConfig({ audio, limits: free }, { captureIntervalSec: 4, clipLengthSec: 10 }).captureIntervalSec).toBe(10);
  });
});
