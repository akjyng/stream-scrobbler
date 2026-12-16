/** Which stream each channel is broadcasting, cached and refreshed every `refreshSec` (SPEC §5). */
import type { HelixClient, LiveStream } from "./helix.js";

export type StreamState =
  | { readonly status: "live"; readonly stream: LiveStream }
  | { readonly status: "offline" }
  | { readonly status: "unknown"; readonly reason: string };

interface Entry {
  state: StreamState;
  checkedAt: number;
}

export class StreamTracker {
  private readonly cache = new Map<string, Entry>();
  private readonly now: () => number;

  constructor(
    /** The current client; undefined while Twitch isn't set up. */
    private readonly helix: () => Pick<HelixClient, "getStream"> | undefined,
    private readonly options: { readonly refreshSec: () => number; readonly now?: () => number },
  ) {
    this.now = options.now ?? Date.now;
  }

  /** Forget what is known, after the Twitch keys changed. */
  reset(): void {
    this.cache.clear();
  }

  async current(channel: string): Promise<StreamState> {
    const helix = this.helix();
    if (!helix) return { status: "unknown", reason: "Twitch isn't set up: add its keys under Settings" };
    const key = channel.toLowerCase();
    const now = this.now();
    const cached = this.cache.get(key);
    if (cached && now - cached.checkedAt < this.options.refreshSec() * 1000) return cached.state;

    let state: StreamState;
    try {
      const stream = await helix.getStream(key);
      state = stream ? { status: "live", stream } : { status: "offline" };
    } catch (e) {
      // Keep using a stream we knew was live: a short Twitch outage doesn't end it.
      state = cached?.state.status === "live" ? cached.state : { status: "unknown", reason: e instanceof Error ? e.message : String(e) };
    }
    this.cache.set(key, { state, checkedAt: now });
    return state;
  }
}
