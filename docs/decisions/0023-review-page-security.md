# 0023 — How the review page authenticates, and DNS rebinding

**Status:** Accepted

## Context
The review page calls the local API, which needs the pairing token. The page is served by the
same app, on a loopback port. Two risks: a website reading the API through DNS rebinding (its
own host name re-pointed at 127.0.0.1 makes it same-origin with the app, so CORS and the
origin check don't help), and the token leaking from the page.

## Options
1. **Embed the token in the served HTML** as a meta tag, and refuse any request whose `Host`
   header isn't `127.0.0.1`, `localhost` or `[::1]`.
2. Make the user paste the token into the page once (stored in localStorage).
3. A session cookie set by a login step.

## Decision
Option 1, with a strict content security policy on the page (only the app's own scripts and
connections; framing only by the app and extension pages) and `no-store` caching.

## Rationale
Only something that can already read the page from loopback gets the token, and the Host
check stops rebinding: a rebinding page's requests carry its own host name. Cross-origin
sites can't read the HTML (no CORS for them). Option 2 adds a step for no gain, since anyone
who can load the page from loopback could read the token anyway; option 3 adds state and
CSRF handling. The extension's side panel frames the page rather than holding its own copy of
the UI, and frames only loopback addresses, so the token never passes through the extension.
