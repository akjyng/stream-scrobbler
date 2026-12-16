# 0029 — Last.fm and Twitch keys in the settings page

**Status:** Accepted

## Context
The Last.fm and Twitch keys could only be set in a `.env` file, followed by a restart. That was the
hardest step of the setup, above all in the desktop app.

## Options
1. Keep the file, and open it from the tray menu.
2. Store the keys in the database, entered on the settings page.
3. Store them in the operating system's credential store.

## Decision
Option 2. Environment variables still work and win over stored keys, as for provider settings.
The app checks keys with the service before saving, and uses them at once without a restart.

## Rationale
Provider tokens and the Last.fm session are already in the same database, so this adds no new kind
of exposure: anyone who can read that file could already act for the user. The API never returns
keys. A credential store would protect better against other programs reading the file, but needs
native code per system, and would have to cover the provider tokens and the session as well.
