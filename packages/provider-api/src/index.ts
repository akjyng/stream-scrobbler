/**
 * The contract between Stream Scrobbler and recognition provider plugins.
 *
 * A provider package's default export is a {@link RecognitionProvider}. The host loads it,
 * validates its manifest, creates an instance with the user's settings, and passes it raw
 * PCM clips in the format the manifest asks for. The provider does its own encoding or
 * fingerprinting and returns a {@link RecognitionResult}.
 *
 * This package has no runtime dependencies. Its only runtime code is the version constant,
 * an identity helper and the dependency-free validators the host also uses, so depending on
 * it costs a provider nothing.
 *
 * Versioning: additive, optional changes keep {@link PROVIDER_API_VERSION}; anything that
 * breaks existing providers or hosts increments it. The package's major version matches it.
 */

/** The contract version this package describes. Providers copy it into `manifest.apiVersion`. */
export const PROVIDER_API_VERSION = 1;

/** A recognition provider plugin: a manifest plus a factory for configured instances. */
export interface RecognitionProvider {
  readonly manifest: ProviderManifest;
  /**
   * Create a configured instance. Called when the provider becomes active and again whenever
   * its settings change (the previous instance is disposed first).
   */
  create(ctx: ProviderContext): Promise<ProviderInstance>;
  /**
   * Find the album cover of a song this provider recognised earlier. Optional, for services
   * that can do it without a recognition request. Called at most once a week per song, only when
   * `artworkUrl` was missing and the app's own lookups found nothing. Return undefined if there
   * is no cover; throw if the service couldn't answer, so it is tried again later.
   */
  findArtwork?(track: RecognisedTrack, opts: { readonly fetch: typeof fetch; readonly signal: AbortSignal }): Promise<string | undefined>;
}

/** Static description of a provider: identity, requirements, limits and capabilities. */
export interface ProviderManifest {
  /** Stable identifier, lowercase `[a-z0-9-]`, e.g. `"audd"`. Used in config and storage. */
  readonly id: string;
  /** Human-readable name shown in the UI. */
  readonly name: string;
  /** The provider package's semver version. */
  readonly version: string;
  /** The {@link PROVIDER_API_VERSION} the provider was built against. */
  readonly apiVersion: number;
  readonly description: string;
  readonly homepage?: string;
  /**
   * `false` if the provider relies on an undocumented or unofficial service. The UI shows a
   * warning for such providers.
   */
  readonly official: boolean;
  /** The audio format the provider wants to receive. */
  readonly audio: AudioRequirements;
  /** Limits the host enforces on the provider's behalf. */
  readonly limits: ProviderLimits;
  /** Settings the user can or must provide (API keys etc.). Drives the settings form. */
  readonly settings: readonly SettingField[];
  readonly capabilities: ProviderCapabilities;
}

export interface AudioRequirements {
  /** Sample rate in Hz, e.g. 16000 or 44100. */
  readonly sampleRate: number;
  readonly channels: 1 | 2;
  /** Accepted clip lengths in seconds; the user's setting is clamped to this range. */
  readonly clipLengthSec: { readonly min: number; readonly max: number; readonly default: number };
}

export interface ProviderLimits {
  /** The host never calls `recognise` more often than this. */
  readonly minIntervalSec: number;
  readonly maxPerHour?: number;
  readonly maxPerDay?: number;
  /** How calls are paid for; drives usage warnings in the UI. */
  readonly billing: "free" | "quota" | "per-request";
}

export interface ProviderCapabilities {
  /** Results report the position within the song (`songOffsetSec`). */
  readonly songOffset: boolean;
  /** Results report track duration (`durationSec`). */
  readonly duration: boolean;
}

interface SettingFieldBase {
  /** Key under which the value appears in {@link ProviderContext.settings}. */
  readonly key: string;
  readonly label: string;
  readonly description?: string;
  readonly required: boolean;
}

/** One configurable setting. The UI builds its form from these declarations. */
export type SettingField =
  | (SettingFieldBase & { readonly type: "secret" })
  | (SettingFieldBase & { readonly type: "string"; readonly default?: string })
  | (SettingFieldBase & {
      readonly type: "number";
      readonly default?: number;
      readonly min?: number;
      readonly max?: number;
    })
  | (SettingFieldBase & { readonly type: "boolean"; readonly default?: boolean })
  | (SettingFieldBase & {
      readonly type: "select";
      readonly options: readonly { readonly value: string; readonly label: string }[];
      readonly default?: string;
    });

export type SettingValue = string | number | boolean;

/** What the host gives a provider when creating an instance. */
export interface ProviderContext {
  /** The user's settings, already validated against `manifest.settings` with defaults applied. */
  readonly settings: Readonly<Record<string, SettingValue>>;
  /** Use this instead of the global `fetch`, so the host can add timeouts and tests can mock it. */
  readonly fetch: typeof fetch;
  readonly log: (level: "debug" | "info" | "warn" | "error", message: string, data?: object) => void;
}

export interface ProviderInstance {
  /**
   * Recognise one clip. Must not throw for expected failures: return an `error` result instead.
   * Should stop work promptly when `signal` aborts (the host enforces a timeout through it).
   */
  recognise(clip: AudioClip, opts: { readonly signal: AbortSignal }): Promise<RecognitionResult>;
  /** Release resources (connections, WebAssembly memory). Optional. */
  dispose?(): Promise<void>;
}

/** A clip of raw audio in the format the manifest requested. */
export interface AudioClip {
  /** Interleaved signed 16-bit PCM samples. */
  readonly pcm: Int16Array;
  readonly sampleRate: number;
  readonly channels: 1 | 2;
  /** Wall-clock time the clip started, UTC milliseconds since the Unix epoch. */
  readonly capturedAt: number;
}

export type RecognitionErrorReason =
  | "rate-limited"
  | "quota"
  | "auth"
  | "unavailable"
  | "bad-input"
  | "transient";

export type RecognitionResult =
  | { readonly kind: "match"; readonly track: RecognisedTrack }
  /** The clip was processed but no song was found. A normal outcome, not an error. */
  | { readonly kind: "no-match" }
  | {
      readonly kind: "error";
      readonly reason: RecognitionErrorReason;
      readonly message: string;
      readonly retryAfterSec?: number;
    };

export interface RecognisedTrack {
  readonly artist: string;
  readonly title: string;
  readonly album?: string;
  readonly releaseYear?: number;
  /** Position within the song, in seconds, where the clip occurred. */
  readonly songOffsetSec?: number;
  readonly durationSec?: number;
  /** Stable id for this track within this provider; used to group observations. */
  readonly providerTrackId?: string;
  readonly isrc?: string;
  /**
   * Address of the album cover (https, about 200 px or more), if the service sends one. The app
   * only shows covers from servers it knows; see the specification.
   */
  readonly artworkUrl?: string;
  readonly links?: readonly { readonly label: string; readonly url: string }[];
  /** Free-text remarks for the reviewer, e.g. "plays faster than the original". */
  readonly notes?: readonly string[];
}

/**
 * Identity helper that gives a provider definition full type checking and inference:
 * `export default defineProvider({ manifest: {...}, create: async (ctx) => ... })`.
 */
export function defineProvider(provider: RecognitionProvider): RecognitionProvider {
  return provider;
}

export { validateManifest, validateResult, type ValidationProblem } from "./validate.js";
