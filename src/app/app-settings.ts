/** User-editable app settings, stored as JSON under the "app" settings key. */
import { z } from "zod";
import type { PlaySettings } from "../core/plays.js";
import type { Repository } from "./db/repository.js";

export interface AppSettings extends PlaySettings {
  readonly captureIntervalSec: number;
  /** Longest time between clips while a confirmed song plays (SPEC §4). */
  readonly confirmedIntervalSec: number;
  /** Viewer latency: how far behind the broadcast you hear the stream (SPEC §5). */
  readonly streamLatencySec: number;
  /** Added to every VOD position; negative lands just before the song. */
  readonly vodOffsetSec: number;
  /** How often to re-check which stream a channel is broadcasting. */
  readonly streamRefreshSec: number;
  readonly clipLengthSec?: number;
  /** Send approved plays to Last.fm without pressing the button (SPEC §6). */
  readonly autoScrobble: boolean;
  /** What the review page shows. Covers also send each song's artist and title to Apple, and to Deezer if Apple has no cover. */
  readonly showArtwork: boolean;
  readonly showChannel: boolean;
  readonly showVodNote: boolean;
  /** Time into the broadcast and VOD link. They are recorded either way. */
  readonly showStreamDetails: boolean;
  /** Say so on songs that can be scrobbled. Songs that can't always say why. */
  readonly showCanScrobble: boolean;
  /** Put plays under a heading for each broadcast. */
  readonly groupByStream: boolean;
  /** Look for a newer release on GitHub once a day. */
  readonly checkForUpdates: boolean;
  /** User daily caps per provider id (SPEC §7). */
  readonly providerDailyCaps: Readonly<Record<string, number>>;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  captureIntervalSec: 30,
  confirmedIntervalSec: 75,
  minConfirmations: 2,
  startToleranceSec: 10,
  playGapSec: 90,
  streamLatencySec: 5,
  vodOffsetSec: -10,
  streamRefreshSec: 120,
  autoScrobble: false,
  showArtwork: true,
  showChannel: true,
  showVodNote: true,
  showStreamDetails: true,
  showCanScrobble: true,
  groupByStream: true,
  checkForUpdates: true,
  providerDailyCaps: {},
};

export const appSettingsSchema = z.strictObject({
  captureIntervalSec: z.number().min(5).max(3600).optional(),
  confirmedIntervalSec: z.number().min(5).max(3600).optional(),
  clipLengthSec: z.number().min(1).max(60).optional(),
  minConfirmations: z.number().int().min(1).max(10).optional(),
  startToleranceSec: z.number().min(1).max(120).optional(),
  playGapSec: z.number().min(10).max(3600).optional(),
  streamLatencySec: z.number().min(0).max(120).optional(),
  vodOffsetSec: z.number().min(-600).max(600).optional(),
  streamRefreshSec: z.number().min(30).max(3600).optional(),
  autoScrobble: z.boolean().optional(),
  showArtwork: z.boolean().optional(),
  showChannel: z.boolean().optional(),
  showVodNote: z.boolean().optional(),
  showStreamDetails: z.boolean().optional(),
  showCanScrobble: z.boolean().optional(),
  groupByStream: z.boolean().optional(),
  checkForUpdates: z.boolean().optional(),
  providerDailyCaps: z.record(z.string(), z.number().int().min(0)).optional(),
});

export function loadAppSettings(repo: Pick<Repository, "getSetting">): AppSettings {
  const parsed = appSettingsSchema.safeParse(repo.getSetting("app") ?? {});
  if (!parsed.success) return DEFAULT_APP_SETTINGS;
  const stored = Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined));
  return { ...DEFAULT_APP_SETTINGS, ...stored };
}

/**
 * Default daily cap for providers billed per request, so leaving capture running can't run up a
 * bill unnoticed (about 50 minutes of listening at a 30-second interval). Raise it in settings.
 */
export const DEFAULT_PER_REQUEST_DAILY_CAP = 100;

export function dailyCapFor(
  settings: Pick<AppSettings, "providerDailyCaps">,
  providerId: string,
  billing: "free" | "quota" | "per-request" | undefined,
): number | undefined {
  return settings.providerDailyCaps[providerId] ?? (billing === "per-request" ? DEFAULT_PER_REQUEST_DAILY_CAP : undefined);
}
