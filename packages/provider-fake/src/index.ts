/**
 * A scriptable recognition provider for tests and demos. It never recognises real audio:
 * it returns whatever its script says, in order, then a fallback (by default "no match").
 */
import {
  PROVIDER_API_VERSION,
  type AudioClip,
  type AudioRequirements,
  type ProviderCapabilities,
  type ProviderContext,
  type ProviderLimits,
  type ProviderManifest,
  type RecognitionProvider,
  type RecognitionResult,
} from "@stream-scrobbler/provider-api";

/** One scripted response. */
export type FakeStep =
  | RecognitionResult
  /** Reject with an Error carrying this message (a provider that breaks the no-throw rule). */
  | { readonly throw: string }
  /** Never settle until the signal aborts; then reject with the abort reason. */
  | { readonly hang: true }
  /** Resolve with `result` after `delayMs`, unless aborted first. */
  | { readonly delayMs: number; readonly result: RecognitionResult };

/** Manifest overrides; nested sections are merged with the defaults. */
export type FakeManifestOverrides = Partial<
  Omit<ProviderManifest, "audio" | "limits" | "capabilities">
> & {
  readonly audio?: Partial<AudioRequirements>;
  readonly limits?: Partial<ProviderLimits>;
  readonly capabilities?: Partial<ProviderCapabilities>;
};

export interface FakeProviderOptions {
  readonly manifest?: FakeManifestOverrides;
  /** Responses used in order, shared across all instances of this provider. */
  readonly script?: readonly FakeStep[];
  /** Response once the script is exhausted. Default: `{ kind: "no-match" }`. */
  readonly fallback?: FakeStep;
}

/** A fake provider that also records how it was used. */
export interface FakeProvider extends RecognitionProvider {
  /** Every clip passed to `recognise`, across instances, in order. */
  readonly received: AudioClip[];
  /** Every context passed to `create`, in order. */
  readonly contexts: ProviderContext[];
  /** How many instances have been disposed. */
  readonly disposed: number;
}

const DEFAULT_MANIFEST: ProviderManifest = {
  id: "fake",
  name: "Fake provider",
  version: "1.0.0",
  apiVersion: PROVIDER_API_VERSION,
  description: "Returns scripted results for tests and demos. Does not recognise real audio.",
  official: true,
  audio: { sampleRate: 16000, channels: 1, clipLengthSec: { min: 1, max: 20, default: 10 } },
  limits: { minIntervalSec: 0, billing: "free" },
  settings: [],
  capabilities: { songOffset: true, duration: false },
};

export function createFakeProvider(options: FakeProviderOptions = {}): FakeProvider {
  const overrides = options.manifest ?? {};
  const manifest: ProviderManifest = {
    ...DEFAULT_MANIFEST,
    ...overrides,
    audio: { ...DEFAULT_MANIFEST.audio, ...overrides.audio },
    limits: { ...DEFAULT_MANIFEST.limits, ...overrides.limits },
    capabilities: { ...DEFAULT_MANIFEST.capabilities, ...overrides.capabilities },
  };
  const queue = [...(options.script ?? [])];
  const fallback: FakeStep = options.fallback ?? { kind: "no-match" };
  const received: AudioClip[] = [];
  const contexts: ProviderContext[] = [];
  let disposed = 0;

  return {
    manifest,
    received,
    contexts,
    get disposed() {
      return disposed;
    },
    create(ctx) {
      contexts.push(ctx);
      return Promise.resolve({
        recognise(clip, { signal }) {
          received.push(clip);
          return play(queue.shift() ?? fallback, signal);
        },
        dispose() {
          disposed += 1;
          return Promise.resolve();
        },
      });
    },
  };
}

function play(step: FakeStep, signal: AbortSignal): Promise<RecognitionResult> {
  if ("throw" in step) return Promise.reject(new Error(step.throw));
  if ("hang" in step) return waitForAbort(signal);
  if ("delayMs" in step) return delay(step.delayMs, signal).then(() => step.result);
  return Promise.resolve(step);
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error("aborted");
}

function waitForAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    if (signal.aborted) {
      reject(abortReason(signal));
      return;
    }
    signal.addEventListener("abort", () => { reject(abortReason(signal)); }, { once: true });
  });
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortReason(signal));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort(): void {
      clearTimeout(timer);
      reject(abortReason(signal));
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Default export: a fake provider that never matches. Safe to list in a provider config for demos. */
export default createFakeProvider();
