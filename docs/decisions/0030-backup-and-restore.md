# 0030 — Backup as a file that adds missing songs

**Status:** Accepted

## Context
All songs are in one database file, with no way to save or move them.

## Options
1. Offer a copy of the database.
2. Write the songs to a JSON file, and restore by replacing everything.
3. Write the songs to a JSON file, and restore by adding what is missing.

## Decision
Option 3, plus a CSV export for other programs. Approved songs return to review when restored.

## Rationale
The database also holds API keys, the Last.fm session and the pairing token, which don't belong in
a file people copy to a cloud folder. Adding only missing songs can't destroy anything, so restoring
the wrong file does no harm, and it also merges two computers. An approved song in an old backup may
have been scrobbled after the backup was made, and automatic scrobbling would send it again, which
record 0024 rules out.
