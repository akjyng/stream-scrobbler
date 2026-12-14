/**
 * Opt-in live check against the real Twitch API (npm run test:live, with TWITCH_CLIENT_ID and
 * TWITCH_CLIENT_SECRET in the environment). Uses a few API points; no side effects.
 * TWITCH_LIVE_CHANNEL picks the channel to look up (default: a large, usually live channel).
 */
import { describe, expect, it } from "vitest";
import { HelixClient } from "../../src/app/twitch/helix.js";

const id = process.env.TWITCH_CLIENT_ID ?? "";
const secret = process.env.TWITCH_CLIENT_SECRET ?? "";
const configured = id !== "" && secret !== "" && !id.startsWith("your-");

describe.skipIf(!configured)("Twitch Helix live", () => {
  it("gets a token, looks a channel up and, if live, finds its VOD", async () => {
    const helix = new HelixClient({ clientId: id, clientSecret: secret, fetch });
    const channel = process.env.TWITCH_LIVE_CHANNEL ?? "thebausffs";
    const stream = await helix.getStream(channel);
    console.log(`stream for ${channel}:`, JSON.stringify(stream));
    if (stream) {
      expect(stream.startedAt).toBeLessThan(Date.now());
      const archive = await helix.findArchive(stream.userId, stream.id);
      console.log("archive:", JSON.stringify(archive));
    }
  }, 30_000);
});
