/**
 * Opt-in live check against the real Last.fm API (npm run test:live, with LASTFM_API_KEY and
 * LASTFM_SHARED_SECRET in the environment). One signed auth.getToken call: proves the key,
 * the secret and the request signing (including format=json being left out of api_sig).
 * No side effects: the token is discarded and nothing is scrobbled.
 */
import { describe, it } from "vitest";
import { LastfmClient } from "../../src/app/lastfm/client.js";

const key = process.env.LASTFM_API_KEY ?? "";
const secret = process.env.LASTFM_SHARED_SECRET ?? process.env.LASTFM_API_SECRET ?? "";
const configured = key !== "" && secret !== "" && !key.startsWith("your-");

describe.skipIf(!configured)("Last.fm live", () => {
  it("accepts a signed request with our key and secret", async () => {
    await new LastfmClient({ apiKey: key, sharedSecret: secret, fetch }).checkCredentials();
  }, 30_000);
});
