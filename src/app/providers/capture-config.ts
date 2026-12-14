import type { AudioRequirements, ProviderLimits } from "@stream-scrobbler/provider-api";

/** What the extension needs to capture clips for the active provider. */
export interface CaptureConfig {
  readonly sampleRate: number;
  readonly channels: 1 | 2;
  readonly clipLengthSec: number;
  readonly captureIntervalSec: number;
}

export interface CapturePreferences {
  readonly captureIntervalSec: number;
  readonly clipLengthSec?: number;
}

/**
 * Combine the provider's declared audio format and limits with the user's preferences:
 * clip length is clamped to the provider's range; the interval is never shorter than the
 * provider's minimum interval or the clip length (clips never overlap).
 */
export function deriveCaptureConfig(
  manifest: { readonly audio: AudioRequirements; readonly limits: Pick<ProviderLimits, "minIntervalSec"> },
  prefs: CapturePreferences,
): CaptureConfig {
  const { min, max, default: fallback } = manifest.audio.clipLengthSec;
  const clipLengthSec = Math.min(max, Math.max(min, prefs.clipLengthSec ?? fallback));
  return {
    sampleRate: manifest.audio.sampleRate,
    channels: manifest.audio.channels,
    clipLengthSec,
    captureIntervalSec: Math.max(prefs.captureIntervalSec, manifest.limits.minIntervalSec, clipLengthSec),
  };
}
