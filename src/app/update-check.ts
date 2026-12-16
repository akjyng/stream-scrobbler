/** Looks once a day for a newer release on GitHub. It only tells you; installing is up to you. */
import { z } from "zod";

const REPOSITORY = "akjyng/stream-scrobbler";
export const RELEASES_URL = `https://github.com/${REPOSITORY}/releases/latest`;
const LATEST_API = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;
const CHECK_EVERY_MS = 24 * 3_600_000;
const RETRY_AFTER_MS = 3_600_000;

const releaseSchema = z.object({ tag_name: z.string() });

function parseVersion(text: string): [number, number, number] | undefined {
  const m = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(text);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

/** Whether release `tag` (1.2.3 or v1.2.3) is newer than `current`. Anything else, such as a beta, isn't. */
export function isNewer(tag: string, current: string): boolean {
  const a = parseVersion(tag);
  const b = parseVersion(current);
  if (!a || !b) return false;
  const i = [0, 1, 2].find((n) => a[n] !== b[n]);
  return i !== undefined && (a[i] ?? 0) > (b[i] ?? 0);
}

export interface UpdateStatus {
  readonly current: string;
  /** The newer version, or null if there is none (or it isn't known). */
  readonly latest: string | null;
  readonly url: string;
}

export class UpdateCheck {
  private latest: string | null = null;
  private nextAt = 0;
  private running: Promise<void> | undefined;

  constructor(
    private readonly opts: {
      readonly current: string;
      readonly fetch: typeof fetch;
      readonly enabled: () => boolean;
      readonly now?: () => number;
      readonly log?: (level: "info" | "warn", message: string) => void;
    },
  ) {}

  status(): UpdateStatus {
    return { current: this.opts.current, latest: this.opts.enabled() ? this.latest : null, url: RELEASES_URL };
  }

  /** Checks if it's time to. Call regularly; never rejects. */
  tick(): Promise<void> {
    const now = (this.opts.now ?? Date.now)();
    if (!this.opts.enabled() || now < this.nextAt) return Promise.resolve();
    this.running ??= this.check()
      .then(
        () => {
          this.nextAt = now + CHECK_EVERY_MS;
        },
        (e: unknown) => {
          this.nextAt = now + RETRY_AFTER_MS;
          this.opts.log?.("warn", `couldn't check for updates: ${e instanceof Error ? e.message : String(e)}`);
        },
      )
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }

  private async check(): Promise<void> {
    const res = await this.opts.fetch(LATEST_API, { headers: { accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(10_000) });
    if (res.status === 404) return; // nothing released yet
    if (!res.ok) throw new Error(`GitHub returned HTTP ${String(res.status)}`);
    const tag = releaseSchema.parse(await res.json()).tag_name;
    const found = isNewer(tag, this.opts.current) ? tag.replace(/^v/, "") : null;
    if (found !== null && found !== this.latest) this.opts.log?.("info", `version ${found} is available: ${RELEASES_URL}`);
    this.latest = found;
  }
}
