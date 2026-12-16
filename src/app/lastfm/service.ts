/**
 * Connects to Last.fm (web auth) and scrobbles approved plays (SPEC §6).
 *
 * - Only approved, eligible plays are sent; ineligible ones stay approved with the reason.
 * - A play is sent at most once: it leaves "approved" as soon as Last.fm answers for it, and if
 *   the app stops mid-send, the plays being sent are marked failed on the next start rather
 *   than re-sent (the user checks their profile and re-approves if needed).
 * - With automatic scrobbling on, the app calls `autoScrobble` regularly. It sends only plays that
 *   have finished and stayed approved and unchanged for a minute, so a misclick can be undone.
 * - Transient errors back off (1, 2, 4 … 60 minutes); an invalid session disconnects.
 */
import { randomBytes } from "node:crypto";
import { scrobbleBatches, type ScrobbleItem, type ScrobbleOutcome } from "../../core/lastfm.js";
import type { PlayRecord, Repository } from "../db/repository.js";
import { LastfmError } from "./client.js";

export interface LastfmApi {
  authUrl(callbackUrl: string): string;
  getSession(token: string): Promise<{ name: string; key: string }>;
  scrobble(sessionKey: string, items: readonly ScrobbleItem[]): Promise<ScrobbleOutcome[]>;
}

export interface LastfmStatus {
  readonly configured: boolean;
  readonly connected: boolean;
  readonly user: string | null;
  /** The stored session stopped working: connect again. */
  readonly needsReconnect: boolean;
  /** No sending before this time (UTC ms) after errors or Last.fm's daily limit. */
  readonly blockedUntil: number | null;
  readonly lastRun: ScrobbleRun | null;
}

export interface ScrobbleRun {
  readonly at: number;
  readonly sent: number;
  readonly scrobbled: number;
  readonly rejected: number;
  readonly failed: number;
  /** Still approved, to be sent again later (e.g. Last.fm's daily limit). */
  readonly waiting: number;
  readonly skipped: readonly { readonly id: string; readonly reason: string }[];
  readonly error?: string;
}

const SESSION_KEY = "lastfm.session";
const RECONNECT_KEY = "lastfm.needsReconnect";
const SENDING_KEY = "lastfm.sending";
const STATE_TTL_MS = 10 * 60_000;
const BACKOFF_MIN_MS = 60_000;
const BACKOFF_MAX_MS = 60 * 60_000;
/** How long a play must stay approved and unchanged before it is sent automatically. */
const AUTO_DELAY_MS = 60_000;
/** Automatic pause after an error that waiting won't fix. */
const AUTO_PAUSE_MS = 60 * 60_000;
const UNKNOWN_NOTE = "Last.fm's answer couldn't be read, so this may or may not have been scrobbled: check your Last.fm profile before approving it again.";

export interface LastfmServiceOptions {
  readonly repo: Repository;
  /** Undefined when LASTFM_API_KEY / LASTFM_SHARED_SECRET aren't set. */
  readonly api: LastfmApi | undefined;
  readonly now?: () => number;
  readonly newState?: () => string;
  readonly log?: (level: "info" | "warn", message: string) => void;
}

export class LastfmService {
  private readonly now: () => number;
  private readonly newState: () => string;
  private readonly states = new Map<string, number>();
  private blockedUntil: number | null = null;
  private backoffMs = 0;
  private lastRun: ScrobbleRun | null = null;
  private running: Promise<ScrobbleRun> | undefined;
  private autoRunning: Promise<void> | undefined;
  private autoPausedUntil = 0;
  /** Plays waiting to be sent automatically: what would be sent, and since when. */
  private readonly autoWaiting = new Map<string, { readonly content: string; readonly since: number }>();

  constructor(private readonly opts: LastfmServiceOptions) {
    this.now = opts.now ?? Date.now;
    this.newState = opts.newState ?? (() => randomBytes(16).toString("hex"));
    this.recoverInterrupted();
  }

  status(): LastfmStatus {
    const session = this.session();
    return {
      configured: this.opts.api !== undefined,
      connected: session !== undefined,
      user: session?.name ?? null,
      needsReconnect: this.opts.repo.getKv(RECONNECT_KEY) === "1",
      blockedUntil: this.blockedUntil !== null && this.blockedUntil > this.now() ? this.blockedUntil : null,
      lastRun: this.lastRun,
    };
  }

  /** The Last.fm page to send the user to. `appOrigin` is where the app is reached, e.g. http://127.0.0.1:8790. */
  startAuth(appOrigin: string): string {
    const api = this.requireApi();
    const state = this.newState();
    this.states.set(state, this.now() + STATE_TTL_MS);
    return api.authUrl(`${appOrigin}/lastfm/callback?state=${state}`);
  }

  async completeAuth(state: string, token: string): Promise<{ ok: true; user: string } | { ok: false; error: string }> {
    const api = this.requireApi();
    const expires = this.states.get(state);
    if (expires === undefined) return { ok: false, error: "This sign-in link isn't one the app started (or it was already used). Start again from Settings." };
    this.states.delete(state);
    if (expires < this.now()) return { ok: false, error: "This sign-in link expired. Start again from Settings." };
    try {
      const session = await api.getSession(token);
      this.opts.repo.setKv(SESSION_KEY, JSON.stringify(session));
      this.opts.repo.setKv(RECONNECT_KEY, "0");
      this.autoPausedUntil = 0;
      this.opts.log?.("info", `connected to Last.fm as ${session.name}`);
      return { ok: true, user: session.name };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  disconnect(): void {
    this.opts.repo.setKv(SESSION_KEY, "");
    this.opts.repo.setKv(RECONNECT_KEY, "0");
  }

  /** Send every approved, eligible play. Concurrent calls share one pass. */
  scrobbleApproved(): Promise<ScrobbleRun> {
    // An automatic pass may be sending only some of them: let it finish, then send the rest.
    this.running ??= (this.autoRunning ?? Promise.resolve())
      .then(() => this.run())
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }

  /** One automatic pass: send the plays that are due. Never rejects. */
  autoScrobble(): Promise<void> {
    if (this.running) return Promise.resolve();
    this.autoRunning ??= this.autoPass()
      .catch((e: unknown) => {
        this.autoPausedUntil = this.now() + AUTO_PAUSE_MS;
        this.opts.log?.("warn", `automatic scrobbling failed: ${e instanceof Error ? e.message : String(e)}`);
      })
      .finally(() => {
        this.autoRunning = undefined;
      });
    return this.autoRunning;
  }

  /** Resolves when nothing is being sent. */
  async idle(): Promise<void> {
    await this.autoRunning;
    await this.running?.catch(() => undefined);
  }

  private async autoPass(): Promise<void> {
    const now = this.now();
    const ready = this.opts.repo.listApprovedPlays().filter((p) => p.closed && p.eligibility.eligible);
    const due = new Set<string>();
    for (const id of this.autoWaiting.keys()) if (!ready.some((p) => p.id === id)) this.autoWaiting.delete(id);
    for (const p of ready) {
      const content = JSON.stringify(toItem(p));
      const waiting = this.autoWaiting.get(p.id);
      if (waiting?.content !== content) this.autoWaiting.set(p.id, { content, since: now });
      else if (now - waiting.since >= AUTO_DELAY_MS) due.add(p.id);
    }
    const status = this.status();
    if (due.size === 0 || !status.configured || !status.connected || status.blockedUntil !== null || now < this.autoPausedUntil) return;
    const run = await this.run(due);
    if (run.error !== undefined) {
      this.opts.log?.("warn", `automatic scrobbling: ${run.error}`);
      if (this.status().blockedUntil === null) this.autoPausedUntil = now + AUTO_PAUSE_MS;
    }
  }

  /** `only`: leave other approved plays for later. */
  private async run(only?: ReadonlySet<string>): Promise<ScrobbleRun> {
    const tally = { sent: 0, scrobbled: 0, rejected: 0, failed: 0, waiting: 0 };
    const skipped: { id: string; reason: string }[] = [];
    const finish = (error?: string): ScrobbleRun => {
      this.lastRun = { at: this.now(), ...tally, skipped, ...(error !== undefined && { error }) };
      return this.lastRun;
    };

    const api = this.opts.api;
    if (!api) return finish("Last.fm is not configured: set LASTFM_API_KEY and LASTFM_SHARED_SECRET in .env and restart.");
    const session = this.session();
    if (!session) return finish("Not connected to Last.fm: connect in Settings.");
    if (this.blockedUntil !== null && this.blockedUntil > this.now()) {
      return finish(`Last.fm asked to wait: try again after ${new Date(this.blockedUntil).toISOString()}.`);
    }

    const items: ScrobbleItem[] = [];
    for (const p of this.opts.repo.listApprovedPlays()) {
      if (only && !only.has(p.id)) continue;
      if (p.eligibility.eligible) items.push(toItem(p));
      else skipped.push({ id: p.id, reason: p.eligibility.reason });
    }

    for (const batch of scrobbleBatches(items)) {
      const error = await this.sendBatch(api, session.key, batch, tally);
      if (error !== undefined) return finish(error);
    }
    if (tally.waiting === 0) {
      this.blockedUntil = null;
      this.backoffMs = 0;
    }
    this.autoPausedUntil = 0;
    return finish();
  }

  /** Returns an error message if the pass must stop. */
  private async sendBatch(api: LastfmApi, sk: string, batch: readonly ScrobbleItem[], tally: Record<"sent" | "scrobbled" | "rejected" | "failed" | "waiting", number>): Promise<string | undefined> {
    const repo = this.opts.repo;
    repo.setKv(SENDING_KEY, JSON.stringify(batch.map((i) => i.id)));
    let outcomes: ScrobbleOutcome[];
    try {
      outcomes = await api.scrobble(sk, batch);
    } catch (e) {
      repo.setKv(SENDING_KEY, "[]");
      if (!(e instanceof LastfmError)) throw e;
      switch (e.kind) {
        case "session":
          repo.setKv(SESSION_KEY, "");
          repo.setKv(RECONNECT_KEY, "1");
          return `${e.message}. Reconnect Last.fm in Settings.`;
        case "transient":
        case "rate-limited":
          this.backOff();
          return `${e.message}. Will be able to try again after ${new Date(this.blockedUntil ?? 0).toISOString()}.`;
        case "config":
          return `${e.message}. Check LASTFM_API_KEY and LASTFM_SHARED_SECRET in .env.`;
        case "rejected":
          if (batch.length > 1) {
            for (const item of batch) {
              const err = await this.sendBatch(api, sk, [item], tally);
              if (err !== undefined) return err;
            }
            return undefined;
          }
          tally.sent += 1;
          for (const item of batch) if (repo.setScrobbleResult(item.id, "failed", e.message)) tally.failed += 1;
          return undefined;
      }
    }
    tally.sent += batch.length;
    let limited = false;
    for (const o of outcomes) {
      if (o.outcome === "accepted") {
        if (repo.setScrobbleResult(o.id, "scrobbled", null)) tally.scrobbled += 1;
      } else if (o.outcome === "unknown") {
        if (repo.setScrobbleResult(o.id, "failed", UNKNOWN_NOTE)) tally.failed += 1;
      } else if (o.retry) {
        limited = true;
        if (repo.setScrobbleResult(o.id, "approved", o.reason)) tally.waiting += 1;
      } else if (repo.setScrobbleResult(o.id, "rejected", o.reason)) {
        tally.rejected += 1;
      }
    }
    repo.setKv(SENDING_KEY, "[]");
    if (limited) this.backOff(BACKOFF_MAX_MS);
    return undefined;
  }

  private backOff(fixedMs?: number): void {
    this.backoffMs = fixedMs ?? (this.backoffMs === 0 ? BACKOFF_MIN_MS : Math.min(this.backoffMs * 2, BACKOFF_MAX_MS));
    this.blockedUntil = this.now() + this.backoffMs;
  }

  private recoverInterrupted(): void {
    const raw = this.opts.repo.getKv(SENDING_KEY);
    if (raw === undefined || raw === "" || raw === "[]") return;
    let ids: unknown;
    try {
      ids = JSON.parse(raw);
    } catch {
      ids = [];
    }
    if (Array.isArray(ids)) {
      for (const id of ids) if (typeof id === "string") this.opts.repo.setScrobbleResult(id, "failed", UNKNOWN_NOTE);
    }
    this.opts.repo.setKv(SENDING_KEY, "[]");
  }

  private session(): { name: string; key: string } | undefined {
    const raw = this.opts.repo.getKv(SESSION_KEY);
    if (raw === undefined || raw === "") return undefined;
    try {
      const s = JSON.parse(raw) as { name?: unknown; key?: unknown };
      return typeof s.name === "string" && typeof s.key === "string" ? { name: s.name, key: s.key } : undefined;
    } catch {
      return undefined;
    }
  }

  private requireApi(): LastfmApi {
    if (!this.opts.api) throw new Error("Last.fm is not configured: set LASTFM_API_KEY and LASTFM_SHARED_SECRET in .env and restart.");
    return this.opts.api;
  }
}

function toItem(p: PlayRecord): ScrobbleItem {
  return {
    id: p.id,
    artist: p.artist,
    title: p.title,
    ...(p.album !== null && p.album !== "" && { album: p.album }),
    ...(p.durationSec !== null && { durationSec: p.durationSec }),
    startedAt: p.estimatedStart,
  };
}
