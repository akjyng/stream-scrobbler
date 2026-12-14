/** The Twitch channel login a tab is watching, or undefined if it isn't a live channel page. */

// First path segments that are Twitch pages, not channels.
const RESERVED = new Set([
  "directory", "videos", "settings", "subscriptions", "inventory", "wallet", "drops", "friends",
  "messages", "payments", "prime", "search", "downloads", "jobs", "p", "store", "turbo", "popout",
  "moderator", "u", "login", "signup", "logout", "following", "broadcast",
]);
const LOGIN = /^[a-z0-9_]{1,25}$/;
const TWITCH_HOSTS = new Set(["twitch.tv", "www.twitch.tv", "m.twitch.tv"]);

export function channelFromUrl(url: string): string | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  if (u.hostname === "player.twitch.tv") {
    const c = u.searchParams.get("channel")?.toLowerCase();
    return c !== undefined && LOGIN.test(c) ? c : undefined;
  }
  if (!TWITCH_HOSTS.has(u.hostname)) return undefined;
  const parts = u.pathname.split("/").filter((p) => p !== "");
  if (parts.length !== 1) return undefined;
  const login = (parts[0] ?? "").toLowerCase();
  return LOGIN.test(login) && !RESERVED.has(login) ? login : undefined;
}
