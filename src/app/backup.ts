/**
 * Songs as files: a CSV for spreadsheets, and a backup that can be restored. Neither contains
 * keys, the Last.fm sign-in or the pairing token, so the files are safe to keep elsewhere.
 */
import { validateResult } from "@stream-scrobbler/provider-api";
import { z } from "zod";
import type { Play } from "../core/plays.js";
import type { PlayRecord, SavedPlay } from "./db/repository.js";

const FORMAT = "livestream-scrobbler-backup";
const VERSION = 1;

const id = z.string().min(1).max(200);
const time = z.number().int().min(0).max(8.64e15);
const text = z.string().max(1000);
const seconds = z.number().min(0).max(86_400 * 365);
const track = z.unknown().refine((t) => validateResult({ kind: "match", track: t }).length === 0, "is not a valid song");

const playSchema = z.object({
  id,
  songKey: z.string().min(1).max(3000),
  providerId: id,
  track,
  observationIds: z.array(id).max(10_000),
  impliedStarts: z.array(z.number()).max(10_000),
  estimatedStart: z.number().min(0).max(8.64e15),
  startApproximate: z.boolean(),
  detectedAt: time,
  heardFrom: z.number(),
  heardUntil: z.number(),
  lastMatchAt: time,
  confirmed: z.boolean(),
  closed: z.boolean(),
  closedReason: z.enum(["superseded", "gap", "duration"]).optional(),
  closedAt: time.optional(),
  ignoreDuration: z.boolean(),
  pausedMs: z.number().min(0).optional(),
});

const savedSchema = z.object({
  play: playSchema,
  channel: z.string().regex(/^[A-Za-z0-9_]{1,50}$/).nullable(),
  stream: z.object({ id, userId: id, startedAt: time }).nullable(),
  videoId: z.string().regex(/^\d{1,30}$/).nullable(),
  edits: z
    .strictObject({
      artist: text.min(1).optional(),
      title: text.min(1).optional(),
      album: text.nullable().optional(),
      durationSec: seconds.nullable().optional(),
      estimatedStart: time.optional(),
    })
    .nullable(),
  vodOffsetAdjustSec: z.number().min(-3600).max(3600),
  reviewStatus: z.enum(["pending", "approved", "scrobbled", "rejected", "failed"]),
  reviewNote: z.string().max(2000).nullable(),
  scrobbledAt: time.nullable(),
  deletedAt: time.nullable(),
});

const backupSchema = z.object({ format: z.literal(FORMAT), version: z.number().int().min(1), songs: z.array(z.unknown()) });

export function createBackup(songs: readonly SavedPlay[], now: number): object {
  return { format: FORMAT, version: VERSION, createdAt: new Date(now).toISOString(), songs };
}

const NOT_SENT_AGAIN = "Restored from a backup. It was approved then, and may have been scrobbled since: check your Last.fm profile before approving it again.";

/** Reads a backup file. A file with anything wrong in it is refused as a whole. */
export function readBackup(input: unknown): { ok: true; songs: SavedPlay[] } | { ok: false; error: string } {
  const file = backupSchema.safeParse(input);
  if (!file.success) return { ok: false, error: "This isn't a Livestream Scrobbler backup." };
  if (file.data.version > VERSION) return { ok: false, error: "This backup was made by a newer version of the app. Update the app first." };
  const songs: SavedPlay[] = [];
  for (const [i, raw] of file.data.songs.entries()) {
    const parsed = savedSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return { ok: false, error: `The backup is damaged: song ${String(i + 1)}, ${issue?.path.join(".") ?? ""}: ${issue?.message ?? "invalid"}` };
    }
    songs.push(asRestored(parsed.data as unknown as SavedPlay));
  }
  return { ok: true, songs };
}

/** Whatever was going on when the backup was made is over, and nothing may be sent twice. */
function asRestored(s: SavedPlay): SavedPlay {
  const play: Play = s.play.closed ? s.play : { ...s.play, closed: true, closedReason: "gap", closedAt: s.play.lastMatchAt };
  return s.reviewStatus === "approved" ? { ...s, play, reviewStatus: "pending", reviewNote: NOT_SENT_AGAIN } : { ...s, play };
}

/** Spreadsheets run cells that start like a formula, and song titles come from outside. */
function cell(value: string | number | null): string {
  if (value === null) return "";
  const s = typeof value === "string" && /^[=+\-@\t\r]/.test(value) ? `'${value}` : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

const isoOrNull = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

const COLUMNS: readonly (readonly [string, (p: PlayRecord) => string | number | null])[] = [
  ["artist", (p) => p.artist],
  ["title", (p) => p.title],
  ["album", (p) => p.album],
  ["length_sec", (p) => p.durationSec],
  ["started_at_utc", (p) => isoOrNull(p.estimatedStart)],
  ["detected_at_utc", (p) => isoOrNull(p.detectedAt)],
  ["channel", (p) => p.channel],
  ["stream_elapsed_sec", (p) => p.streamElapsedSec],
  ["vod_link", (p) => (p.vod?.status === "found" ? p.vod.url : null)],
  ["status", (p) => (p.reviewStatus === "pending" && !p.confirmed ? "unconfirmed" : p.reviewStatus)],
  ["scrobbled_at_utc", (p) => isoOrNull(p.scrobbledAt)],
];

/** The byte order mark makes Excel read it as UTF-8. */
export function toCsv(plays: readonly PlayRecord[]): string {
  const lines = [COLUMNS.map(([name]) => name), ...plays.map((p) => COLUMNS.map(([, get]) => cell(get(p))))];
  return `\uFEFF${lines.map((l) => l.join(",")).join("\r\n")}\r\n`;
}

