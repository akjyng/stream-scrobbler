# 0027 — Automatic listening in Firefox

**Status:** Accepted

## Context
Listening has to be started by hand for every stream, and is easily forgotten. Firefox lets the
extension attach to the player without a click once the user has granted access to Twitch.
Chrome's tab capture always needs a click.

## Options
1. Leave it manual everywhere.
2. Automatic in Firefox, on by default.
3. Automatic in Firefox, off by default, with an optional list of channels.

## Decision
Option 3. Listening sends audio to a provider and can cost money, so the user turns it on. The
background script looks for a tab to listen to whenever a page loads, a tab closes or the
settings change, so one rule covers every case.

## Consequences
- A stop by hand must be remembered per tab and channel, or it would start again at once.
- The player may only be connected once the page's audio is allowed, which can take a click:
  connecting a player to a blocked audio context silences it.
- Firefox gets a feature that Chrome can't have.
