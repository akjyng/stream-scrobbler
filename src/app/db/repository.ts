/** All SQL lives here. Callers work with domain types; rows never leak out. */
import type { DatabaseSync } from "node:sqlite";
import type { RecognisedTrack, RecognitionResult, SettingValue } from "@stream-scrobbler/provider-api";
import { playedSec, type Play, type PlayState } from "../../core/plays.js";
import type { ProviderSettingsStore, UsageStore } from "../providers/host.js";
import { streamElapsedSec, vodLink, vodTimestampSec } from "../../core/stream-timing.js";
import type { LiveStream } from "../twitch/helix.js";

const DAY_MS = 24 * 3_600_000;
const REOPEN_WINDOW_MS = 15 * 60_000;

export type ReviewStatus = "pending" | "approved" | "scrobbled" | "rejected" | "failed";
export type PlayFilter = "unconfirmed" | ReviewStatus;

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
}

const PLAY_COLUMNS = `p.id, p.provider_id, p.channel, p.engine_json, p.review_status, p.stream_id, p.twitch_user_id,
  p.stream_started_at, p.vod_offset_adjust_sec, v.video_id, v.status AS vod_status
  FROM plays p LEFT JOIN vods v ON v.stream_id = p.stream_id`;

export class Repository {
  readonly providerSettings: ProviderSettingsStore;
  readonly usageStore: UsageStore;

  constructor(private readonly db: DatabaseSync, private readonly now: () => number = Date.now) {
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

  listPlays(options: { readonly filter?: PlayFilter; readonly limit?: number }, timing: StreamTimingSettings = DEFAULT_TIMING): PlayRecord[] {
    const where =
      options.filter === undefined
        ? ""
        : options.filter === "unconfirmed"
          ? "WHERE p.confirmed = 0"
          : "WHERE p.confirmed = 1 AND p.review_status = ?";
    const params = options.filter !== undefined && options.filter !== "unconfirmed" ? [options.filter] : [];
    const rows = this.db
      .prepare(`SELECT ${PLAY_COLUMNS} ${where} ORDER BY p.estimated_start DESC LIMIT ?`)
      .all(...params, options.limit ?? 500) as unknown as PlayRow[];
    return rows.map((r) => toRecord(r, timing));
  }

  /** Set a play's own VOD offset adjustment. False if there is no such play. */
  setVodOffsetAdjust(id: string, seconds: number): boolean {
    return this.db.prepare("UPDATE plays SET vod_offset_adjust_sec = ?, updated_at = ? WHERE id = ?").run(seconds, this.now(), id).changes > 0;
  }

  getPlay(id: string, timing: StreamTimingSettings = DEFAULT_TIMING): PlayRecord | undefined {
    const row = this.db.prepare(`SELECT ${PLAY_COLUMNS} WHERE p.id = ?`).get(id) as PlayRow | undefined;
    return row ? toRecord(row, timing) : undefined;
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
}

function vodInfo(row: PlayRow, elapsed: number | null, timing: StreamTimingSettings): VodInfo | null {
  if (row.stream_id === null || elapsed === null) return null;
  if (row.vod_status === "found" && row.video_id !== null) {
    const timestampSec = vodTimestampSec(elapsed, timing.vodOffsetSec, row.vod_offset_adjust_sec);
    return { status: "found", videoId: row.video_id, timestampSec, url: vodLink(row.video_id, timestampSec), note: MUTED_NOTE };
  }
  return { status: row.vod_status === "none" ? "none" : "pending" };
}

function toRecord(row: PlayRow, timing: StreamTimingSettings): PlayRecord {
  const play = JSON.parse(row.engine_json) as Play;
  const elapsed = row.stream_started_at === null ? null : streamElapsedSec(play.estimatedStart, row.stream_started_at, timing.streamLatencySec);
  return {
    id: row.id,
    providerId: row.provider_id,
    channel: row.channel,
    artist: play.track.artist,
    title: play.track.title,
    album: play.track.album ?? null,
    durationSec: play.track.durationSec ?? null,
    track: play.track,
    estimatedStart: play.estimatedStart,
    startApproximate: play.startApproximate,
    detectedAt: play.detectedAt,
    heardFrom: play.heardFrom,
    heardUntil: play.heardUntil,
    playedSec: playedSec(play),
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
  };
}
