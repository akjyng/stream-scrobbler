/**
 * The provider host: owns the active recognition provider and is the only code that calls it.
 *
 * It enforces what the contract promises but doesn't trust providers to do themselves:
 * clip format, call limits, timeouts (via the abort signal and a race, for providers that
 * ignore it), and the result shape. Any throw, hang or invalid result becomes an
 * `unavailable` error, and every error feeds the pause policy (SPEC §7).
 */
import {
  validateResult,
  type AudioClip,
  type ProviderInstance,
  type ProviderManifest,
  type RecognisedTrack,
  type RecognitionProvider,
  type RecognitionResult,
  type SettingValue,
} from "@stream-scrobbler/provider-api";
import { deriveCaptureConfig, type CaptureConfig, type CapturePreferences } from "./capture-config.js";
import { checkLimits, effectiveLimits, limitNotice, recordCall, type CallLog, type LimitNotice } from "./limits.js";
import type { LoadedProvider } from "./loader.js";
import { nextPauseState, type PauseState } from "./pause.js";
import {
  applySettingsUpdate,
  describeSettings,
  resolveSettings,
  type Env,
  type SettingDescription,
  type SettingProblem,
} from "./settings.js";

export interface ProviderSettingsStore {
  get(providerId: string): Readonly<Record<string, SettingValue>>;
  set(providerId: string, settings: Readonly<Record<string, SettingValue>>): void;
}

/** Persists provider calls so limits and usage counts survive restarts. */
export interface UsageStore {
  /** Calls in the 24 hours before `now` (ascending) and the all-time total. */
  load(providerId: string, now: number): { log: number[]; total: number };
  record(providerId: string, at: number): void;
}

type LogLevel = "debug" | "info" | "warn" | "error";

export interface HostOptions {
  readonly loaded: readonly LoadedProvider[];
  /** Id of the active provider from the provider config, if any. */
  readonly active: string | null;
  readonly settingsStore: ProviderSettingsStore;
  /** Optional persistence for call history; without it, usage resets on restart. */
  readonly usageStore?: UsageStore;
  readonly env: Env;
  readonly fetch: typeof fetch;
  readonly capturePrefs: () => CapturePreferences;
  /** The user's daily call cap for a provider (0/undefined = none beyond the provider's own). */
  readonly userDailyCap: (providerId: string) => number | undefined;
  /** Called after the active provider changes, so it can be saved to the provider config. */
  readonly onActiveChange?: (providerId: string | null) => void;
  readonly now?: () => number;
  /** Per-call timeout for `create` and `recognise`. Default 20 s. */
  readonly timeoutMs?: number;
  readonly random?: () => number;
  readonly log?: (level: LogLevel, message: string, data?: object) => void;
}

export type HostOutcome =
  | { readonly kind: "recognised"; readonly providerId: string; readonly result: RecognitionResult }
  | {
      readonly kind: "skipped";
      readonly reason: "no-provider" | "misconfigured" | "paused" | "limit" | "format-mismatch";
      readonly detail: string;
      readonly retryAt?: number;
    };

export interface HostStatus {
  readonly active: string | null;
  readonly state: "idle" | "ready" | "paused" | "misconfigured";
  readonly pause?: { readonly reason: string; readonly message: string; readonly until: number };
  readonly problems?: readonly SettingProblem[];
  /** Set when a request limit is used up, or nearly. `yours`: it is the app's daily cap, which the user can change. */
  readonly limit?: LimitNotice & { readonly yours: boolean };
}

export interface ProviderInfo {
  readonly packageName: string;
  readonly status: "loaded" | "failed";
  readonly source?: "provider-dir" | "bundled";
  readonly id?: string;
  readonly error?: string;
  readonly manifest?: ProviderManifest;
  readonly active: boolean;
  /** Settings are complete and valid. */
  readonly ready: boolean;
  readonly settings?: Record<string, SettingDescription>;
  readonly usage?: { readonly today: number; readonly total: number };
}

interface Usage {
  log: CallLog;
  total: number;
}

class TimeoutError extends Error {}

function startOfUtcDay(t: number): number {
  const d = new Date(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export class ProviderHost {
  private readonly providers = new Map<string, RecognitionProvider>();
  private activeId: string | null;
  private instance: ProviderInstance | null = null;
  private pause: PauseState = { consecutiveFailures: 0 };
  private readonly usage = new Map<string, Usage>();
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly loaded: LoadedProvider[];

  constructor(private readonly options: HostOptions) {
    this.loaded = [...options.loaded];
    for (const entry of options.loaded) {
      if (entry.status === "loaded") this.providers.set(entry.provider.manifest.id, entry.provider);
    }
    this.activeId = options.active !== null && this.providers.has(options.active) ? options.active : null;
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? 20_000;
  }

  /** Recognise one clip with the active provider, unless something says not to. Never throws. */
  async recognise(clip: AudioClip): Promise<HostOutcome> {
    const id = this.activeId;
    const provider = id === null ? undefined : this.providers.get(id);
    if (id === null || !provider) return { kind: "skipped", reason: "no-provider", detail: "no recognition provider is active" };
    const { manifest } = provider;
    const now = this.now();

    if (this.pause.pausedUntil !== undefined && now < this.pause.pausedUntil) {
      return {
        kind: "skipped",
        reason: "paused",
        detail: `${this.pause.reason ?? "paused"}: ${this.pause.message ?? ""}`,
        retryAt: this.pause.pausedUntil,
      };
    }
    if (clip.sampleRate !== manifest.audio.sampleRate || clip.channels !== manifest.audio.channels) {
      return {
        kind: "skipped",
        reason: "format-mismatch",
        detail: `provider wants ${String(manifest.audio.sampleRate)} Hz × ${String(manifest.audio.channels)} ch; got ${String(clip.sampleRate)} Hz × ${String(clip.channels)} ch`,
      };
    }
    const usage = this.usageFor(id);
    const decision = checkLimits(usage.log, effectiveLimits(manifest.limits, this.options.userDailyCap(id)), now);
    if (!decision.allowed) {
      return { kind: "skipped", reason: "limit", detail: `${decision.reason} limit reached`, retryAt: decision.retryAt };
    }

    const settings = resolveSettings(id, manifest.settings, this.options.settingsStore.get(id), this.options.env);
    if (!settings.ok) {
      return {
        kind: "skipped",
        reason: "misconfigured",
        detail: settings.problems.map((p) => `${p.key} ${p.message}`).join("; "),
      };
    }

    usage.log = recordCall(usage.log, now);
    usage.total += 1;
    this.options.usageStore?.record(id, now);

    const result = await this.call(id, provider, settings.values, clip);
    this.pause = nextPauseState(this.pause, result, this.now(), this.options.random ? { random: this.options.random } : {});
    if (result.kind === "error") this.log("warn", `provider ${id}: ${result.reason}: ${result.message}`);
    return { kind: "recognised", providerId: id, result };
  }

  /** Run create (if needed) and recognise under a timeout, normalising every failure. */
  private async call(
    id: string,
    provider: RecognitionProvider,
    settings: Record<string, SettingValue>,
    clip: AudioClip,
  ): Promise<RecognitionResult> {
    const ac = new AbortController();
    const timer = setTimeout(() => {
      ac.abort(new TimeoutError(`timed out after ${String(this.timeoutMs)} ms`));
    }, this.timeoutMs);
    const aborted = new Promise<never>((_resolve, reject) => {
      ac.signal.addEventListener("abort", () => { reject(ac.signal.reason as Error); }, { once: true });
    });
    aborted.catch(() => undefined); // the race below observes it; avoid unhandled rejections

    try {
      if (!this.instance) {
        this.instance = await Promise.race([
          provider.create({
            settings,
            fetch: this.options.fetch,
            log: (level, message, data) => { this.log(level, `[${id}] ${message}`, data); },
          }),
          aborted,
        ]);
      }
      const result: unknown = await Promise.race([this.instance.recognise(clip, { signal: ac.signal }), aborted]);
      const problems = validateResult(result);
      if (problems.length > 0) {
        return {
          kind: "error",
          reason: "unavailable",
          message: `provider returned an invalid result: ${problems.map((p) => `${p.path} ${p.message}`).join("; ")}`,
        };
      }
      return result as RecognitionResult;
    } catch (e) {
      const message = e instanceof TimeoutError ? e.message : `provider failed: ${errorMessage(e)}`;
      return { kind: "error", reason: "unavailable", message };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The cover of a song this provider recognised, if it can find one. Needs no settings and no
   * active provider, and isn't a recognition request. Throws if the provider couldn't tell.
   */
  async findArtwork(providerId: string, track: RecognisedTrack, signal: AbortSignal): Promise<string | undefined> {
    const url: unknown = await this.providers.get(providerId)?.findArtwork?.(track, { fetch: this.options.fetch, signal });
    return typeof url === "string" ? url : undefined;
  }

  /** Change the active provider (or none). Disposes the current instance. */
  async setActive(providerId: string | null): Promise<{ ok: true } | { ok: false; error: string }> {
    if (providerId !== null && !this.providers.has(providerId)) {
      return { ok: false, error: `no loaded provider with id "${providerId}"` };
    }
    await this.disposeInstance();
    this.activeId = providerId;
    this.pause = { consecutiveFailures: 0 };
    this.options.onActiveChange?.(providerId);
    return { ok: true };
  }

  /**
   * Validate and save a settings update. If it is for the active provider, the current
   * instance is disposed (the next clip creates one with the new settings) and any pause is
   * cleared, since the change may fix an auth or configuration error.
   */
  updateSettings(
    providerId: string,
    input: Readonly<Record<string, unknown>>,
  ): { ok: true } | { ok: false; problems: readonly SettingProblem[] } {
    const provider = this.providers.get(providerId);
    if (!provider) return { ok: false, problems: [{ key: "(provider)", message: `no loaded provider with id "${providerId}"` }] };
    const result = applySettingsUpdate(provider.manifest.settings, this.options.settingsStore.get(providerId), input);
    if (!result.ok) return result;
    this.options.settingsStore.set(providerId, result.stored);
    if (providerId === this.activeId) {
      void this.disposeInstance();
      this.pause = { consecutiveFailures: 0 };
    }
    return { ok: true };
  }

  captureConfig(): CaptureConfig | null {
    const provider = this.activeId === null ? undefined : this.providers.get(this.activeId);
    return provider ? deriveCaptureConfig(provider.manifest, this.options.capturePrefs()) : null;
  }

  status(): HostStatus {
    const id = this.activeId;
    const provider = id === null ? undefined : this.providers.get(id);
    if (id === null || !provider) return { active: null, state: "idle" };
    const { pausedUntil, reason, message } = this.pause;
    if (pausedUntil !== undefined && this.now() < pausedUntil) {
      return { active: id, state: "paused", pause: { reason: reason ?? "unknown", message: message ?? "", until: pausedUntil } };
    }
    const settings = resolveSettings(id, provider.manifest.settings, this.options.settingsStore.get(id), this.options.env);
    if (!settings.ok) return { active: id, state: "misconfigured", problems: settings.problems };
    const { limits } = provider.manifest;
    const notice = limitNotice(this.usageFor(id).log, effectiveLimits(limits, this.options.userDailyCap(id)), this.now());
    if (!notice) return { active: id, state: "ready" };
    const yours = notice.window === "daily" && (limits.maxPerDay === undefined || notice.max < limits.maxPerDay);
    return { active: id, state: "ready", limit: { ...notice, yours } };
  }

  /** Add a provider loaded after startup (installed from the page). Replaces an entry for the same package. */
  addLoaded(entry: LoadedProvider): { ok: true } | { ok: false; error: string } {
    const others = this.loaded.filter((l) => l.packageName !== entry.packageName);
    if (entry.status === "loaded") {
      const id = entry.provider.manifest.id;
      const owner = others.find((l) => l.status === "loaded" && l.provider.manifest.id === id);
      if (owner) return { ok: false, error: `provider id "${id}" is already used by ${owner.packageName}` };
      this.providers.set(id, entry.provider);
    }
    this.loaded.splice(0, this.loaded.length, ...others, entry);
    return { ok: true };
  }

  /** Every listed package, loaded or not, with what the settings UI shows. Never includes secrets. */
  list(): ProviderInfo[] {
    return this.loaded.map((entry): ProviderInfo => {
      if (entry.status === "failed") {
        return {
          packageName: entry.packageName,
          status: "failed",
          error: entry.error,
          ...(entry.id !== undefined && { id: entry.id }),
          active: false,
          ready: false,
        };
      }
      const { manifest } = entry.provider;
      const stored = this.options.settingsStore.get(manifest.id);
      const usage = this.usageFor(manifest.id);
      const dayStart = startOfUtcDay(this.now());
      return {
        packageName: entry.packageName,
        status: "loaded",
        source: entry.source,
        id: manifest.id,
        manifest,
        active: manifest.id === this.activeId,
        ready: resolveSettings(manifest.id, manifest.settings, stored, this.options.env).ok,
        settings: describeSettings(manifest.id, manifest.settings, stored, this.options.env),
        usage: { today: usage.log.filter((t) => t >= dayStart).length, total: usage.total },
      };
    });
  }

  /** Dispose the active instance. Call on shutdown. */
  async dispose(): Promise<void> {
    await this.disposeInstance();
  }

  private usageFor(id: string): Usage {
    let u = this.usage.get(id);
    if (!u) {
      u = this.options.usageStore?.load(id, this.now()) ?? { log: [], total: 0 };
      this.usage.set(id, u);
    }
    return u;
  }

  private async disposeInstance(): Promise<void> {
    const instance = this.instance;
    this.instance = null;
    if (!instance?.dispose) return;
    try {
      await instance.dispose();
    } catch (e) {
      this.log("warn", `dispose failed: ${errorMessage(e)}`);
    }
  }

  private log(level: LogLevel, message: string, data?: object): void {
    this.options.log?.(level, message, data);
  }
}
