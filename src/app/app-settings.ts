/** User-editable app settings, stored as JSON under the "app" settings key. */
import { z } from "zod";
import type { PlaySettings } from "../core/plays.js";
import type { Repository } from "./db/repository.js";

export interface AppSettings extends PlaySettings {
  readonly captureIntervalSec: number;
  readonly clipLengthSec?: number;
  /** User daily caps per provider id (SPEC §7). */
  readonly providerDailyCaps: Readonly<Record<string, number>>;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  captureIntervalSec: 30,
  minConfirmations: 2,
  startToleranceSec: 10,
  playGapSec: 90,
  providerDailyCaps: {},
};

export const appSettingsSchema = z.strictObject({
  captureIntervalSec: z.number().min(5).max(3600).optional(),
  clipLengthSec: z.number().min(1).max(60).optional(),
  minConfirmations: z.number().int().min(1).max(10).optional(),
  startToleranceSec: z.number().min(1).max(120).optional(),
  playGapSec: z.number().min(10).max(3600).optional(),
  providerDailyCaps: z.record(z.string(), z.number().int().min(0)).optional(),
});

export function loadAppSettings(repo: Pick<Repository, "getSetting">): AppSettings {
  const parsed = appSettingsSchema.safeParse(repo.getSetting("app") ?? {});
  if (!parsed.success) return DEFAULT_APP_SETTINGS;
  const stored = Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined));
  return { ...DEFAULT_APP_SETTINGS, ...stored };
}
