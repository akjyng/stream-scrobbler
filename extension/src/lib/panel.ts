/** The side panel frames the local app's review page, and nothing else. */
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function reviewPageUrl(appUrl: string): string | undefined {
  let url: URL;
  try {
    url = new URL(appUrl);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" || !LOOPBACK.has(url.hostname)) return undefined;
  return `${url.origin}/`;
}
