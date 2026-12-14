/**
 * Finds the VOD (archive) of each stream plays were heard on (SPEC §5). The archive may appear
 * some time after the stream starts, so a missing one is looked up again on a schedule, then
 * given up on. Lookups run in the background and never throw.
 */
import type { Repository, VodRecord } from "../db/repository.js";
import type { HelixClient } from "./helix.js";

/** Minutes to wait before each further lookup of a missing archive. */
export const VOD_RETRY_DELAYS_MIN: readonly number[] = [2, 5, 10, 30, 60];

export class VodResolver {
  private readonly now: () => number;
  private readonly inFlight = new Map<string, Promise<void>>();

  constructor(
    private readonly helix: Pick<HelixClient, "findArchive">,
    private readonly repo: Pick<Repository, "getVod" | "setVod" | "listPendingVods">,
    options: { readonly now?: () => number; readonly log?: (level: "warn", message: string) => void } = {},
  ) {
    this.now = options.now ?? Date.now;
    this.log = options.log;
  }

  private readonly log: ((level: "warn", message: string) => void) | undefined;

  /** Look the stream's VOD up if it isn't known yet and a lookup is due. */
  ensure(streamId: string, userId: string): Promise<void> {
    const existing = this.repo.getVod(streamId);
    if (existing && (existing.status !== "pending" || this.now() < this.dueAt(existing))) return Promise.resolve();
    return this.lookup(existing ?? { streamId, userId, status: "pending", attempts: 0, checkedAt: 0 }, false);
  }

  /** Look up every pending VOD that is due. Call periodically. */
  async tick(): Promise<void> {
    for (const v of this.repo.listPendingVods()) {
      if (this.now() >= this.dueAt(v)) await this.lookup(v, false);
    }
  }

  /** Look again now, whatever the state: finds a late VOD or notices a deleted one. */
  async recheck(streamId: string): Promise<VodRecord | undefined> {
    const existing = this.repo.getVod(streamId);
    if (!existing) return undefined;
    await this.lookup(existing, true);
    return this.repo.getVod(streamId);
  }

  private dueAt(v: VodRecord): number {
    const delay = VOD_RETRY_DELAYS_MIN[Math.max(0, Math.min(v.attempts, VOD_RETRY_DELAYS_MIN.length) - 1)] ?? VOD_RETRY_DELAYS_MIN[0] ?? 2;
    return v.checkedAt + delay * 60_000;
  }

  private lookup(v: VodRecord, forced: boolean): Promise<void> {
    const running = this.inFlight.get(v.streamId);
    if (running) return running;
    const p = this.doLookup(v, forced).finally(() => this.inFlight.delete(v.streamId));
    this.inFlight.set(v.streamId, p);
    return p;
  }

  private async doLookup(v: VodRecord, forced: boolean): Promise<void> {
    const now = this.now();
    try {
      const archive = await this.helix.findArchive(v.userId, v.streamId);
      const attempts = v.attempts + 1;
      if (archive) {
        this.repo.setVod({ streamId: v.streamId, userId: v.userId, videoId: archive.id, status: "found", attempts, checkedAt: now });
      } else {
        const givenUp = v.status === "found" || (!forced && attempts > VOD_RETRY_DELAYS_MIN.length);
        this.repo.setVod({ streamId: v.streamId, userId: v.userId, status: givenUp ? "none" : "pending", attempts, checkedAt: now });
      }
    } catch (e) {
      this.log?.("warn", `VOD lookup for stream ${v.streamId} failed: ${e instanceof Error ? e.message : String(e)}`);
      this.repo.setVod({ ...v, checkedAt: now });
    }
  }
}
