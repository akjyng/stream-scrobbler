import { describe, expect, it } from "vitest";
import { scrobbleEligibility } from "../../../src/core/eligibility.js";

describe("scrobbleEligibility (Last.fm rules)", () => {
  it("needs a track longer than 30 seconds", () => {
    expect(scrobbleEligibility({ durationSec: 30, playedSec: 30 })).toEqual({ eligible: false, reason: "track is 30 s or shorter (Last.fm needs over 30 s)" });
    expect(scrobbleEligibility({ durationSec: 31, playedSec: 16 })).toMatchObject({ eligible: true });
  });

  it("needs half the track played, or 4 minutes, whichever comes first", () => {
    expect(scrobbleEligibility({ durationSec: 200, playedSec: 99 })).toEqual({ eligible: false, reason: "heard 99 s of 200 s; needs 100 s (half the track)" });
    expect(scrobbleEligibility({ durationSec: 200, playedSec: 100 })).toEqual({ eligible: true, reason: "heard 100 s of 200 s (needs 100 s)" });
    expect(scrobbleEligibility({ durationSec: 600, playedSec: 239 })).toEqual({ eligible: false, reason: "heard 239 s of 600 s; needs 240 s (4 minutes)" });
    expect(scrobbleEligibility({ durationSec: 600, playedSec: 240 })).toMatchObject({ eligible: true });
  });

  it("without a known duration, needs 4 minutes heard", () => {
    expect(scrobbleEligibility({ durationSec: undefined, playedSec: 200 })).toEqual({ eligible: false, reason: "duration unknown; heard 200 s, needs 240 s (4 minutes)" });
    expect(scrobbleEligibility({ durationSec: undefined, playedSec: 240 })).toEqual({ eligible: true, reason: "duration unknown; heard 240 s (needs 240 s)" });
  });
});
