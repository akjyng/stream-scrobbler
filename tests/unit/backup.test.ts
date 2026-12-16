import { describe, expect, it } from "vitest";
import { createBackup, readBackup, toCsv } from "../../src/app/backup.js";
import { openDatabase } from "../../src/app/db/database.js";
import { Repository } from "../../src/app/db/repository.js";
import type { Play } from "../../src/core/plays.js";

const T = Date.UTC(2026, 11, 14, 20, 0, 0);
function play(id: string, over: Partial<Play> = {}): Play {
  return {
    id, songKey: `t:${id}`, providerId: "fake", track: { artist: "Artist", title: `Song ${id}`, album: "Album", durationSec: 200 },
    observationIds: ["1", "2"], impliedStarts: [T], estimatedStart: T, startApproximate: false, detectedAt: T + 30_000,
    heardFrom: T + 30_000, heardUntil: T + 190_000, lastMatchAt: T + 180_000, confirmed: true, closed: true,
    closedReason: "duration", closedAt: T + 210_000, ignoreDuration: false, ...over,
  };
}
const repository = () => new Repository(openDatabase(":memory:"), () => T + 3_600_000);

function filled(): Repository {
  const repo = repository();
  const stream = { id: "s1", userId: "u1", login: "chan", startedAt: T - 60_000 };
  repo.upsertPlay(play("sent"), { channel: "chan", stream });
  repo.setVod({ streamId: "s1", userId: "u1", videoId: "777", status: "found", attempts: 1, checkedAt: T });
  repo.setReviewStatus("sent", "approved", ["pending"]);
  repo.setScrobbleResult("sent", "scrobbled", null);
  repo.upsertPlay(play("edited"), { channel: "chan" });
  repo.editPlay("edited", { title: "Better, \"title\"", album: null });
  repo.setVodOffsetAdjust("edited", 7);
  repo.upsertPlay(play("gone"), {});
  repo.setDeleted("gone", true);
  return repo;
}
const roundTrip = (repo: Repository): unknown => JSON.parse(JSON.stringify(createBackup(repo.exportPlays(), T)));
function read(input: unknown) {
  const r = readBackup(input);
  if (!r.ok) throw new Error(r.error);
  return r.songs;
}

describe("backup", () => {
  it("restores songs with their edits, state, stream and VOD", () => {
    const from = filled();
    const to = repository();
    expect(to.importPlays(read(roundTrip(from)))).toEqual({ added: 3, skipped: 0 });
    for (const id of ["sent", "edited", "gone"]) expect(to.getPlay(id)).toEqual(from.getPlay(id));
  });

  it("adds only missing songs and never changes ones already there", () => {
    const from = filled();
    const to = repository();
    to.upsertPlay(play("edited"), {});
    expect(to.importPlays(read(roundTrip(from)))).toEqual({ added: 2, skipped: 1 });
    expect(to.getPlay("edited")?.title).toBe("Song edited");
    expect(to.importPlays(read(roundTrip(from)))).toEqual({ added: 0, skipped: 3 });
  });

  it("doesn't queue approved songs again, as they may have been scrobbled since", () => {
    const from = repository();
    from.upsertPlay(play("a"), {});
    from.setReviewStatus("a", "approved", ["pending"]);
    const to = repository();
    to.importPlays(read(roundTrip(from)));
    expect(to.listApprovedPlays()).toEqual([]);
    expect(to.getPlay("a")).toMatchObject({ reviewStatus: "pending", reviewNote: expect.stringMatching(/backup/) as string });
  });

  it("ends songs that were still playing", () => {
    const from = repository();
    const { closedReason: _r, closedAt: _a, ...open } = play("a", { closed: false });
    from.upsertPlay(open, {});
    const to = repository();
    to.importPlays(read(roundTrip(from)));
    expect(to.getPlay("a")?.closed).toBe(true);
    expect(to.loadEngineState(T + 3_600_000).open).toEqual([]);
  });

  it("holds no secrets", () => {
    const repo = filled();
    repo.setKv("pairing_token", "TOPSECRET");
    repo.setKv("keys.lastfm", "TOPSECRET");
    repo.providerSettings.set("fake", { apiToken: "TOPSECRET" });
    expect(JSON.stringify(roundTrip(repo))).not.toContain("TOPSECRET");
  });

  it.each([
    ["something else", { hello: 1 }, /isn't a Livestream Scrobbler backup/],
    ["a newer format", { format: "livestream-scrobbler-backup", version: 2, songs: [] }, /newer version/],
    ["a damaged song", { format: "livestream-scrobbler-backup", version: 1, songs: [{ play: {} }] }, /song 1/],
  ])("refuses %s", (_name, input, message) => {
    expect(readBackup(input)).toMatchObject({ ok: false, error: expect.stringMatching(message) as string });
  });

  it("refuses a song with an invalid track or VOD", () => {
    const file = roundTrip(filled()) as { songs: { play: { track: object }; videoId: string | null }[] };
    const [first] = file.songs;
    if (!first) throw new Error("empty");
    first.videoId = "../evil";
    expect(readBackup(file).ok).toBe(false);
    first.videoId = null;
    expect(readBackup(file).ok).toBe(true);
    first.play.track = { title: 5 };
    expect(readBackup(file).ok).toBe(false);
  });
});

describe("toCsv", () => {
  it("writes what the list shows, quoted, without deleted songs", () => {
    const csv = toCsv(filled().listPlays({}));
    const lines = csv.split("\r\n");
    expect(lines[0]).toBe("\uFEFFartist,title,album,length_sec,started_at_utc,detected_at_utc,channel,stream_elapsed_sec,vod_link,status,scrobbled_at_utc");
    expect(lines.find((l) => l.includes("Better"))).toBe('Artist,"Better, ""title""",,200,2026-12-14T20:00:00.000Z,2026-12-14T20:00:30.000Z,chan,,,pending,');
    expect(lines.find((l) => l.includes("Song sent"))).toContain("https://www.twitch.tv/videos/777?t=45s,scrobbled,2026-12-14T21:00:00.000Z");
    expect(csv).not.toContain("Song gone");
    expect(lines.length).toBe(4);
  });
  it("keeps spreadsheets from running a title as a formula", () => {
    const repo = repository();
    repo.upsertPlay(play("x", { track: { artist: "A", title: "=HYPERLINK(1)" } }), {});
    expect(toCsv(repo.listPlays({}))).toContain("A,'=HYPERLINK(1),");
  });
});
