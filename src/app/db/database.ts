/**
 * SQLite via Node's built-in `node:sqlite`. Migrations are embedded here and applied in order,
 * tracked with `PRAGMA user_version`. Never edit a released migration: add a new one.
 */
import { DatabaseSync } from "node:sqlite";

const MIGRATIONS: readonly string[] = [
  // 1: observations, plays, settings, provider settings, provider call log, key/value, metadata cache
  `
  CREATE TABLE observations (
    id TEXT PRIMARY KEY,
    provider_id TEXT NOT NULL,
    channel TEXT,
    captured_at INTEGER NOT NULL,
    clip_length_sec REAL NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('match', 'no-match', 'error')),
    artist TEXT,
    title TEXT,
    song_offset_sec REAL,
    track_json TEXT,
    error_reason TEXT,
    error_message TEXT,
    play_id TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX observations_captured_at ON observations (captured_at);

  CREATE TABLE plays (
    id TEXT PRIMARY KEY,
    song_key TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    channel TEXT,
    artist TEXT NOT NULL,
    title TEXT NOT NULL,
    album TEXT,
    duration_sec REAL,
    estimated_start INTEGER NOT NULL,
    start_approximate INTEGER NOT NULL,
    detected_at INTEGER NOT NULL,
    heard_from INTEGER NOT NULL,
    heard_until INTEGER NOT NULL,
    confirmations INTEGER NOT NULL,
    confirmed INTEGER NOT NULL,
    closed INTEGER NOT NULL,
    closed_reason TEXT,
    closed_at INTEGER,
    engine_json TEXT NOT NULL,
    review_status TEXT NOT NULL DEFAULT 'pending'
      CHECK (review_status IN ('pending', 'approved', 'scrobbled', 'rejected', 'failed')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX plays_estimated_start ON plays (estimated_start);
  CREATE INDEX plays_open ON plays (closed, closed_at);

  CREATE TABLE settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL);
  CREATE TABLE provider_settings (provider_id TEXT PRIMARY KEY, settings_json TEXT NOT NULL);
  CREATE TABLE provider_calls (provider_id TEXT NOT NULL, called_at INTEGER NOT NULL);
  CREATE INDEX provider_calls_by_provider ON provider_calls (provider_id, called_at);
  CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE metadata_cache (lookup_key TEXT PRIMARY KEY, duration_sec REAL, fetched_at INTEGER NOT NULL);
  `,
  // 2: the Twitch stream each play was heard on, per-play VOD offset, and VOD lookups per stream
  `
  ALTER TABLE plays ADD COLUMN stream_id TEXT;
  ALTER TABLE plays ADD COLUMN twitch_user_id TEXT;
  ALTER TABLE plays ADD COLUMN stream_started_at INTEGER;
  ALTER TABLE plays ADD COLUMN vod_offset_adjust_sec REAL NOT NULL DEFAULT 0;
  CREATE TABLE vods (
    stream_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    video_id TEXT,
    status TEXT NOT NULL CHECK (status IN ('pending', 'found', 'none')),
    attempts INTEGER NOT NULL,
    checked_at INTEGER NOT NULL
  );
  `,
  // 3: reviewer edits (kept apart from what the engine detected) and soft delete
  `
  ALTER TABLE plays ADD COLUMN edits_json TEXT;
  ALTER TABLE plays ADD COLUMN deleted_at INTEGER;
  `,
  // 4: scrobbling: why a play was rejected/failed or is waiting, and when it was scrobbled
  `
  ALTER TABLE plays ADD COLUMN review_note TEXT;
  ALTER TABLE plays ADD COLUMN scrobbled_at INTEGER;
  `,
  // 5: album cover addresses (null: looked up, none found)
  `
  CREATE TABLE artwork_cache (lookup_key TEXT PRIMARY KEY, url TEXT, fetched_at INTEGER NOT NULL);
  `,
  // 6: a second cover source was added: look again for covers the first didn't have
  `
  DELETE FROM artwork_cache WHERE url IS NULL;
  `,
  // 7: the same, for covers found through the recognition provider
  `
  DELETE FROM artwork_cache WHERE url IS NULL;
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

/** Open (creating if needed) the database at `path` (or ":memory:") and apply pending migrations. */
export function openDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  const current = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.exec("BEGIN");
    try {
      db.exec(MIGRATIONS[v] as string);
      db.exec(`PRAGMA user_version = ${String(v + 1)}`);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  return db;
}
