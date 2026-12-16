/** All SQL lives here. Callers work with domain types; rows never leak out. */
import type { DatabaseSync } from "node:sqlite";
import type { RecognisedTrack, RecognitionResult, SettingValue } from "@stream-scrobbler/provider-api";
import { findDuplicates, type DuplicateCandidate } from "../../core/duplicates.js";
import { playedSec, type Play, type PlayState } from "../../core/plays.js";
import { scrobbleEligibility, type Eligibility } from "../../core/eligibility.js";
import { timestampProblem } from "../../core/lastfm.js";
import type { ProviderSettingsStore, UsageStore } from "../providers/host.js";
import { streamElapsedSec, vodLink, vodTimestampSec } from "../../core/stream-timing.js";
import type { LiveStream } from "../twitch/helix.js";

const DAY_MS = 24 * 3_600_000;
const REOPEN_WINDOW_MS = 15 * 60_000;

export type ReviewStatus = "pending" | "approved" | "scrobbled" | "rejected" | "failed";
export type PlayFilter = "unconfirmed" | "deleted" | ReviewStatus;

/** Reviewer corrections. `null` means "none" (no album, unknown duration). */
export interface PlayEdits {
  readonly artist?: string;
  readonly title?: string;
  readonly album?: string | null;
  readonly durationSec?: number | null;
  readonly estimatedStart?: number;
}
export type EditableField = keyof PlayEdits;
export const EDITABLE_FIELDS: readonly EditableField[] = ["artist", "title", "album", "durationSec", "estimatedStart"];

export interface ObservationRecord {
  readonly id: string;
  readonly providerId: string;
  readonly channel?: string;
  readonly capturedAt: number;
  readonly clipLengthSec: number;
  readonly result: RecognitionResult;
  readonly playId?: string;
}

/** A play as the API and UI see it. Times are UTC ms. */
export interface PlayRecord {
  readonly id: string;
  readonly providerId: string;
  readonly channel: string | null;
  readonly artist: string;
  readonly title: string;
  readonly album: string | null;
  readonly durationSec: number | null;
  readonly track: RecognisedTrack;
  readonly estimatedStart: number;
  readonly startApproximate: boolean;
  readonly detectedAt: number;
  readonly heardFrom: number;
  readonly heardUntil: number;
  readonly playedSec: number;
  readonly confirmations: number;
  readonly confirmed: boolean;
  readonly closed: boolean;
  readonly closedReason: string | null;
  readonly reviewStatus: ReviewStatus;
  /** The Twitch stream the play was heard on (null if unknown: offline, no channel, no Twitch). */
  readonly streamId: string | null;
  readonly twitchUserId: string | null;
  readonly streamStartedAt: number | null;
  /** Seconds into the broadcast at which the song started. */
  readonly streamElapsedSec: number | null;
  readonly vodOffsetAdjustSec: number;
  readonly vod: VodInfo | null;
  /** Fields the reviewer changed (artist, title, … above show the effective values). */
  readonly edited: readonly EditableField[];
  /** What the engine detected, before any edits. */
  readonly detected: {
    readonly artist: string;
    readonly title: string;
    readonly album: string | null;
    readonly durationSec: number | null;
    readonly estimatedStart: number;
  };
  readonly eligibility: Eligibility;
  readonly deleted: boolean;
  /** Why the play was rejected or failed, or why an approved play is waiting. */
  readonly reviewNote: string | null;
  /** When it was scrobbled (UTC ms). */
  readonly scrobbledAt: number | null;
}

/** Another play of the same song, close enough that it may be the same one. */
export interface DuplicateInfo {
  readonly id: string;
  readonly estimatedStart: number;
  readonly reviewStatus: ReviewStatus;
}

/** Everything about a play that a backup keeps. */
export interface SavedPlay {
  readonly play: Play;
  readonly channel: string | null;
  readonly stream: { readonly id: string; readonly userId: string; readonly startedAt: number } | null;
  readonly videoId: string | null;
  readonly edits: PlayEdits | null;
  readonly vodOffsetAdjustSec: number;
  readonly reviewStatus: ReviewStatus;
  readonly reviewNote: string | null;
  readonly scrobbledAt: number | null;
  readonly deletedAt: number | null;
}

export type VodInfo =
  | { readonly status: "found"; readonly videoId: string; readonly timestampSec: number; readonly url: string; readonly note: string }
  | { readonly status: "pending" | "none" };

/** Settings that turn stream data into positions and links. */
export interface StreamTimingSettings {
  readonly streamLatencySec: number;
  readonly vodOffsetSec: number;
}

const DEFAULT_TIMING: StreamTimingSettings = { streamLatencySec: 5, vodOffsetSec: -10 };

/** Helix can't tell an app which parts of a VOD are muted, so every link carries this note. */
export const MUTED_NOTE = "The music may be silent in this VOD: Twitch mutes copyrighted songs, and many streamers keep music out of their VODs.";

export interface VodRecord {
  readonly streamId: string;
  readonly userId: string;
  readonly videoId?: string;
  readonly status: "pending" | "found" | "none";
  /** Lookups that got an answer from Twitch (errors don't count). */
  readonly attempts: number;
  readonly checkedAt: number;
}

interface VodRow {
  stream_id: string;
  user_id: string;
  video_id: string | null;
  status: VodRecord["status"];
  attempts: number;
  checked_at: number;
}

function toVod(r: VodRow): VodRecord {
  return {
    streamId: r.stream_id,
    userId: r.user_id,
    ...(r.video_id !== null && { videoId: r.video_id }),
    status: r.status,
    attempts: r.attempts,
    checkedAt: r.checked_at,
  };
}

interface PlayRow {
  id: string;
  provider_id: string;
  channel: string | null;
  engine_json: string;
  review_status: ReviewStatus;
  stream_id: string | null;
  twitch_user_id: string | null;
  stream_started_at: number | null;
  vod_offset_adjust_sec: number;
  video_id: string | null;
  vod_status: VodRecord["status"] | null;
  edits_json: string | null;
  deleted_at: number | null;
  review_note: string | null;
  scrobbled_at: number | null;
}

/** Text as it is searched: without case or accents. */
function foldText(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

/** What a search looks through: the values shown, so edits count instead of what was detected. */
const SEARCHED = `fold(
  COALESCE(json_extract(p.edits_json, '$.artist'), p.artist) || ' ' ||
  COALESCE(json_extract(p.edits_json, '$.title'), p.title) || ' ' ||
  COALESCE(json_extract(p.edits_json, '$.album'), p.album, '') || ' ' || COALESCE(p.channel, ''))`;

const PLAY_COLUMNS = `p.id, p.provider_id, p.channel, p.engine_json, p.review_status, p.stream_id, p.twitch_user_id,
  p.stream_started_at, p.vod_offset_adjust_sec, v.video_id, v.status AS vod_status, p.edits_json, p.deleted_at,
  p.review_note, p.scrobbled_at
  FROM plays p LEFT JOIN vods v ON v.stream_id = p.stream_id`;

export class Repository {
  readonly providerSettings: ProviderSettingsStore;
  readonly usageStore: UsageStore;

  constructor(private readonly db: DatabaseSync, private readonly now: () => number = Date.now) {
    db.function("fold", { deterministic: true }, (text) => foldText(typeof text === "string" ? text : ""));
    this.providerSettings = {
      get: (id) => {
        const row = db.prepare("SELECT settings_json FROM provider_settings WHERE provider_id = ?").get(id) as
          | { settings_json: string }
          | undefined;
        return row ? (JSON.parse(row.settings_json) as Record<string, SettingValue>) : {};
      },
      set: (id, settings) => {
        db.prepare(
          "INSERT INTO provider_settings (provider_id, settings_json) VALUES (?, ?) ON CONFLICT (provider_id) DO UPDATE SET settings_json = excluded.settings_json",
        ).run(id, JSON.stringify(settings));
      },
    };
    this.usageStore = {
      load: (id, now) => {
        const log = (
          db.prepare("SELECT called_at FROM provider_calls WHERE provider_id = ? AND called_at > ? ORDER BY called_at").all(id, now - DAY_MS) as {
            called_at: number;
          }[]
        ).map((r) => r.called_at);
        const { total } = db.prepare("SELECT COUNT(*) AS total FROM provider_calls WHERE provider_id = ?").get(id) as { total: number };
        return { log, total };
      },
      record: (id, at) => {
        db.prepare("INSERT INTO provider_calls (provider_id, called_at) VALUES (?, ?)").run(id, at);
      },
    };
  }

  getKv(key: string): string | undefined {
    const row = this.db.prepare("SELECT value FROM kv WHERE key = ?").get(key) as { value: string } | undefined;
    return row?.value;
  }

  setKv(key: string, value: string): void {
    this.db.prepare("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  getSetting(key: string): unknown {
    const row = this.db.prepare("SELECT value_json FROM settings WHERE key = ?").get(key) as { value_json: string } | undefined;
    return row ? (JSON.parse(row.value_json) as unknown) : undefined;
  }

  setSetting(key: string, value: unknown): void {
    this.db
      .prepare("INSERT INTO settings (key, value_json) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json")
      .run(key, JSON.stringify(value));
  }

  insertObservation(o: ObservationRecord): void {
    const r = o.result;
    this.db
      .prepare(
        `INSERT INTO observations (id, provider_id, channel, captured_at, clip_length_sec, kind, artist, title,
           song_offset_sec, track_json, error_reason, error_message, play_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        o.id,
        o.providerId,
        o.channel ?? null,
        o.capturedAt,
        o.clipLengthSec,
        r.kind,
        r.kind === "match" ? r.track.artist : null,
        r.kind === "match" ? r.track.title : null,
        r.kind === "match" ? (r.track.songOffsetSec ?? null) : null,
        r.kind === "match" ? JSON.stringify(r.track) : null,
        r.kind === "error" ? r.reason : null,
        r.kind === "error" ? r.message : null,
        o.playId ?? null,
        this.now(),
      );
  }

  countObservations(): Record<string, number> {
    const rows = this.db.prepare("SELECT kind, COUNT(*) AS n FROM observations GROUP BY kind").all() as { kind: string; n: number }[];
    return Object.fromEntries(rows.map((r) => [r.kind, r.n]));
  }

  /** Insert or update a play from the engine. Channel and review fields of an existing play are kept. */
  upsertPlay(play: Play, extra: { readonly channel?: string; readonly stream?: LiveStream }): void {
    const now = this.now();
    this.db
      .prepare(
        `INSERT INTO plays (id, song_key, provider_id, channel, artist, title, album, duration_sec, estimated_start,
           start_approximate, detected_at, heard_from, heard_until, confirmations, confirmed, closed, closed_reason,
           closed_at, engine_json, created_at, updated_at, stream_id, twitch_user_id, stream_started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           song_key = excluded.song_key, artist = excluded.artist, title = excluded.title, album = excluded.album,
           duration_sec = excluded.duration_sec, estimated_start = excluded.estimated_start,
           start_approximate = excluded.start_approximate, detected_at = excluded.detected_at,
           heard_from = excluded.heard_from, heard_until = excluded.heard_until,
           confirmations = excluded.confirmations, confirmed = excluded.confirmed, closed = excluded.closed,
           closed_reason = excluded.closed_reason, closed_at = excluded.closed_at, engine_json = excluded.engine_json,
           channel = COALESCE(plays.channel, excluded.channel), updated_at = excluded.updated_at,
           stream_id = COALESCE(plays.stream_id, excluded.stream_id),
           twitch_user_id = COALESCE(plays.twitch_user_id, excluded.twitch_user_id),
           stream_started_at = COALESCE(plays.stream_started_at, excluded.stream_started_at)`,
      )
      .run(
        play.id,
        play.songKey,
        play.providerId,
        extra.channel ?? null,
        play.track.artist,
        play.track.title,
        play.track.album ?? null,
        play.track.durationSec ?? null,
        play.estimatedStart,
        play.startApproximate ? 1 : 0,
        play.detectedAt,
        play.heardFrom,
        play.heardUntil,
        play.observationIds.length,
        play.confirmed ? 1 : 0,
        play.closed ? 1 : 0,
        play.closedReason ?? null,
        play.closedAt ?? null,
        JSON.stringify(play),
        now,
        now,
        extra.stream?.id ?? null,
        extra.stream?.userId ?? null,
        extra.stream?.startedAt ?? null,
      );
  }

  listPlays(options: { readonly filter?: PlayFilter; readonly limit?: number; readonly search?: string }, timing: StreamTimingSettings = DEFAULT_TIMING): PlayRecord[] {
    const f = options.filter;
    const where =
      f === undefined
        ? "WHERE p.deleted_at IS NULL"
        : f === "deleted"
          ? "WHERE p.deleted_at IS NOT NULL"
          : f === "unconfirmed"
            ? "WHERE p.deleted_at IS NULL AND p.confirmed = 0 AND p.review_status = 'pending'"
            : f === "pending"
              ? "WHERE p.deleted_at IS NULL AND p.confirmed = 1 AND p.review_status = 'pending'"
              : "WHERE p.deleted_at IS NULL AND p.review_status = ?";
    const params = f !== undefined && f !== "deleted" && f !== "unconfirmed" && f !== "pending" ? [f] : [];
    // Every word must appear somewhere.
    const words = foldText(options.search ?? "").split(/\s+/).filter((w) => w !== "");
    const matches = words.map(() => ` AND instr(${SEARCHED}, ?) > 0`).join("");
    const rows = this.db
      .prepare(`SELECT ${PLAY_COLUMNS} ${where}${matches} ORDER BY p.estimated_start DESC LIMIT ?`)
      .all(...params, ...words, options.limit ?? 500) as unknown as PlayRow[];
    return rows.map((r) => toRecord(r, timing, this.now()));
  }

  /** All plays, deleted ones included, oldest first. */
  exportPlays(): SavedPlay[] {
    const rows = this.db.prepare(`SELECT ${PLAY_COLUMNS} ORDER BY p.estimated_start`).all() as unknown as PlayRow[];
    return rows.map((r) => ({
      play: JSON.parse(r.engine_json) as Play,
      channel: r.channel,
      stream:
        r.stream_id !== null && r.twitch_user_id !== null && r.stream_started_at !== null
          ? { id: r.stream_id, userId: r.twitch_user_id, startedAt: r.stream_started_at }
          : null,
      videoId: r.vod_status === "found" ? r.video_id : null,
      edits: r.edits_json === null ? null : (JSON.parse(r.edits_json) as PlayEdits),
      vodOffsetAdjustSec: r.vod_offset_adjust_sec,
      reviewStatus: r.review_status,
      reviewNote: r.review_note,
      scrobbledAt: r.scrobbled_at,
      deletedAt: r.deleted_at,
    }));
  }

  /** Add plays that aren't here yet, all or none. Existing plays are never changed. */
  importPlays(saved: readonly SavedPlay[]): { added: number; skipped: number } {
    const exists = this.db.prepare("SELECT 1 FROM plays WHERE id = ?");
    const review = this.db.prepare(
      `UPDATE plays SET edits_json = ?, vod_offset_adjust_sec = ?, review_status = ?, review_note = ?, scrobbled_at = ?, deleted_at = ? WHERE id = ?`,
    );
    let added = 0;
    this.db.exec("BEGIN");
    try {
      for (const s of saved) {
        if (exists.get(s.play.id) !== undefined) continue;
        this.upsertPlay(s.play, {
          ...(s.channel !== null && { channel: s.channel }),
          ...(s.stream && { stream: { ...s.stream, login: s.channel ?? "" } }),
        });
        const edits = s.edits && Object.keys(s.edits).length > 0 ? JSON.stringify(s.edits) : null;
        review.run(edits, s.vodOffsetAdjustSec, s.reviewStatus, s.reviewNote, s.scrobbledAt, s.deletedAt, s.play.id);
        if (s.stream && !this.getVod(s.stream.id)) {
          const vod = { streamId: s.stream.id, userId: s.stream.userId, attempts: 1, checkedAt: this.now() };
          this.setVod(s.videoId === null ? { ...vod, status: "none" } : { ...vod, status: "found", videoId: s.videoId });
        }
        added++;
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return { added, skipped: saved.length - added };
  }

  /** Possible duplicates by play id. Deleted and rejected plays are left out. */
  listDuplicates(): Map<string, DuplicateInfo> {
    const rows = this.db
      .prepare(
        `SELECT id, artist, title, estimated_start, edits_json, review_status, confirmed FROM plays
         WHERE deleted_at IS NULL AND review_status != 'rejected'`,
      )
      .all() as unknown as { id: string; artist: string; title: string; estimated_start: number; edits_json: string | null; review_status: ReviewStatus; confirmed: number }[];
    const candidates = rows.map((r): DuplicateCandidate & { status: ReviewStatus } => {
      const edits = (r.edits_json === null ? {} : JSON.parse(r.edits_json)) as PlayEdits;
      return {
        id: r.id,
        artist: edits.artist ?? r.artist,
        title: edits.title ?? r.title,
        start: edits.estimatedStart ?? r.estimated_start,
        counts: r.confirmed === 1 || r.review_status !== "pending",
        status: r.review_status,
      };
    });
    return new Map([...findDuplicates(candidates)].map(([id, d]) => [id, { id: d.id, estimatedStart: d.start, reviewStatus: d.status }]));
  }

  /** Apply reviewer edits, and drop the edits named in `revert`. False if there is no such play. */
  editPlay(id: string, set: PlayEdits, revert: readonly EditableField[] = []): boolean {
    const row = this.db.prepare("SELECT edits_json FROM plays WHERE id = ?").get(id) as { edits_json: string | null } | undefined;
    if (!row) return false;
    const edits: Record<string, unknown> = { ...(row.edits_json === null ? {} : (JSON.parse(row.edits_json) as object)), ...set };
    for (const k of revert) Reflect.deleteProperty(edits, k);
    const json = Object.keys(edits).length > 0 ? JSON.stringify(edits) : null;
    this.db.prepare("UPDATE plays SET edits_json = ?, updated_at = ? WHERE id = ?").run(json, this.now(), id);
    return true;
  }

  /** Soft delete (hidden from lists, kept for undo), or restore. False if there is no such play. */
  setDeleted(id: string, deleted: boolean): boolean {
    return this.db.prepare("UPDATE plays SET deleted_at = ?, updated_at = ? WHERE id = ?").run(deleted ? this.now() : null, this.now(), id).changes > 0;
  }

  /** Move a play to `to` if its review status is one of `from`. */
  setReviewStatus(id: string, to: ReviewStatus, from: readonly ReviewStatus[]): "ok" | "missing" | "conflict" {
    const row = this.db.prepare("SELECT review_status FROM plays WHERE id = ?").get(id) as { review_status: ReviewStatus } | undefined;
    if (!row) return "missing";
    if (!from.includes(row.review_status)) return "conflict";
    this.db.prepare("UPDATE plays SET review_status = ?, review_note = NULL, updated_at = ? WHERE id = ?").run(to, this.now(), id);
    return "ok";
  }

  /** Approved plays that aren't deleted, oldest start first (what "scrobble approved" sends). */
  listApprovedPlays(timing: StreamTimingSettings = DEFAULT_TIMING): PlayRecord[] {
    const rows = this.db
      .prepare(`SELECT ${PLAY_COLUMNS} WHERE p.review_status = 'approved' AND p.deleted_at IS NULL`)
      .all() as unknown as PlayRow[];
    return rows.map((r) => toRecord(r, timing, this.now())).sort((a, b) => a.estimatedStart - b.estimatedStart);
  }

  /** Record what happened when an approved play was sent. False unless the play is approved. */
  setScrobbleResult(id: string, status: "scrobbled" | "rejected" | "failed" | "approved", note: string | null): boolean {
    const now = this.now();
    return (
      this.db
        .prepare(`UPDATE plays SET review_status = ?, review_note = ?, scrobbled_at = ?, updated_at = ?
          WHERE id = ? AND review_status = 'approved'`)
        .run(status, note, status === "scrobbled" ? now : null, now, id).changes > 0
    );
  }

  /** Set a play's own VOD offset adjustment. False if there is no such play. */
  setVodOffsetAdjust(id: string, seconds: number): boolean {
    return this.db.prepare("UPDATE plays SET vod_offset_adjust_sec = ?, updated_at = ? WHERE id = ?").run(seconds, this.now(), id).changes > 0;
  }

  getPlay(id: string, timing: StreamTimingSettings = DEFAULT_TIMING): PlayRecord | undefined {
    const row = this.db.prepare(`SELECT ${PLAY_COLUMNS} WHERE p.id = ?`).get(id) as PlayRow | undefined;
    return row ? toRecord(row, timing, this.now()) : undefined;
  }

  /** Engine state to resume with: open plays plus plays closed recently enough to reopen. */
  loadEngineState(now: number): PlayState {
    const rows = this.db
      .prepare("SELECT engine_json, closed FROM plays WHERE closed = 0 OR closed_at > ? ORDER BY estimated_start")
      .all(now - REOPEN_WINDOW_MS) as { engine_json: string; closed: number }[];
    const plays = rows.map((r) => ({ play: JSON.parse(r.engine_json) as Play, closed: r.closed === 1 }));
    return { open: plays.filter((p) => !p.closed).map((p) => p.play), recent: plays.filter((p) => p.closed).map((p) => p.play) };
  }

  getVod(streamId: string): VodRecord | undefined {
    const row = this.db.prepare("SELECT stream_id, user_id, video_id, status, attempts, checked_at FROM vods WHERE stream_id = ?").get(streamId) as
      | VodRow
      | undefined;
    return row ? toVod(row) : undefined;
  }

  setVod(v: VodRecord): void {
    this.db
      .prepare(
        `INSERT INTO vods (stream_id, user_id, video_id, status, attempts, checked_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (stream_id) DO UPDATE SET user_id = excluded.user_id, video_id = excluded.video_id,
           status = excluded.status, attempts = excluded.attempts, checked_at = excluded.checked_at`,
      )
      .run(v.streamId, v.userId, v.videoId ?? null, v.status, v.attempts, v.checkedAt);
  }

  listPendingVods(): VodRecord[] {
    return (this.db.prepare("SELECT stream_id, user_id, video_id, status, attempts, checked_at FROM vods WHERE status = 'pending'").all() as unknown as VodRow[]).map(toVod);
  }

  getCachedDuration(key: string): { durationSec?: number; fetchedAt: number } | undefined {
    const row = this.db.prepare("SELECT duration_sec, fetched_at FROM metadata_cache WHERE lookup_key = ?").get(key) as
      | { duration_sec: number | null; fetched_at: number }
      | undefined;
    if (!row) return undefined;
    return row.duration_sec === null ? { fetchedAt: row.fetched_at } : { durationSec: row.duration_sec, fetchedAt: row.fetched_at };
  }

  setCachedDuration(key: string, durationSec: number | undefined, at: number): void {
    this.db
      .prepare(
        "INSERT INTO metadata_cache (lookup_key, duration_sec, fetched_at) VALUES (?, ?, ?) ON CONFLICT (lookup_key) DO UPDATE SET duration_sec = excluded.duration_sec, fetched_at = excluded.fetched_at",
      )
      .run(key, durationSec ?? null, at);
  }

  getCachedArtwork(key: string): { url: string | null; fetchedAt: number } | undefined {
    const row = this.db.prepare("SELECT url, fetched_at FROM artwork_cache WHERE lookup_key = ?").get(key) as { url: string | null; fetched_at: number } | undefined;
    return row && { url: row.url, fetchedAt: row.fetched_at };
  }

  setCachedArtwork(key: string, url: string | null, at: number): void {
    this.db
      .prepare("INSERT INTO artwork_cache (lookup_key, url, fetched_at) VALUES (?, ?, ?) ON CONFLICT (lookup_key) DO UPDATE SET url = excluded.url, fetched_at = excluded.fetched_at")
      .run(key, url, at);
  }
}

function vodInfo(row: PlayRow, elapsed: number | null, timing: StreamTimingSettings): VodInfo | null {
  if (row.stream_id === null || elapsed === null) return null;
  if (row.vod_status === "found" && row.video_id !== null) {
    const timestampSec = vodTimestampSec(elapsed, timing.vodOffsetSec, row.vod_offset_adjust_sec);
    return { status: "found", videoId: row.video_id, timestampSec, url: vodLink(row.video_id, timestampSec), note: MUTED_NOTE };
  }
  return { status: row.vod_status === "none" ? "none" : "pending" };
}

function eligibilityAt(base: Eligibility, startedAt: number, now: number): Eligibility {
  if (!base.eligible) return base;
  const problem = timestampProblem(startedAt, now);
  return problem === undefined ? base : { eligible: false, reason: problem };
}

function toRecord(row: PlayRow, timing: StreamTimingSettings, now: number): PlayRecord {
  const play = JSON.parse(row.engine_json) as Play;
  const edits = (row.edits_json === null ? {} : JSON.parse(row.edits_json)) as PlayEdits;
  const has = (k: EditableField) => Object.hasOwn(edits, k);
  const artist = edits.artist ?? play.track.artist;
  const title = edits.title ?? play.track.title;
  const album = has("album") ? (edits.album ?? null) : (play.track.album ?? null);
  const durationSec = has("durationSec") ? (edits.durationSec ?? null) : (play.track.durationSec ?? null);
  const estimatedStart = edits.estimatedStart ?? play.estimatedStart;
  const { durationSec: _detectedDuration, ...trackWithoutDuration } = play.track;
  const effective: Play = {
    ...play,
    estimatedStart,
    track: { ...trackWithoutDuration, artist, title, ...(durationSec !== null && { durationSec }) },
  };
  const played = playedSec(effective);
  const elapsed = row.stream_started_at === null ? null : streamElapsedSec(estimatedStart, row.stream_started_at, timing.streamLatencySec);
  return {
    id: row.id,
    providerId: row.provider_id,
    channel: row.channel,
    artist,
    title,
    album,
    durationSec,
    track: play.track,
    estimatedStart,
    startApproximate: play.startApproximate,
    detectedAt: play.detectedAt,
    heardFrom: play.heardFrom,
    heardUntil: play.heardUntil,
    playedSec: played,
    confirmations: play.observationIds.length,
    confirmed: play.confirmed,
    closed: play.closed,
    closedReason: play.closedReason ?? null,
    reviewStatus: row.review_status,
    streamId: row.stream_id,
    twitchUserId: row.twitch_user_id,
    streamStartedAt: row.stream_started_at,
    streamElapsedSec: elapsed,
    vodOffsetAdjustSec: row.vod_offset_adjust_sec,
    vod: vodInfo(row, elapsed, timing),
    edited: EDITABLE_FIELDS.filter(has).sort(),
    detected: {
      artist: play.track.artist,
      title: play.track.title,
      album: play.track.album ?? null,
      durationSec: play.track.durationSec ?? null,
      estimatedStart: play.estimatedStart,
    },
    eligibility: eligibilityAt(scrobbleEligibility({ durationSec: durationSec ?? undefined, playedSec: played }), estimatedStart, now),
    deleted: row.deleted_at !== null,
    reviewNote: row.review_note,
    scrobbledAt: row.scrobbled_at,
  };
}
