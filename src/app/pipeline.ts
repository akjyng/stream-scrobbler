/**
 * The recognition pipeline: clip → provider host → observation → (duration lookup) → play engine
 * → database. Clips are processed strictly one at a time, because each one updates the shared
 * engine state.
 */
import { randomUUID } from "node:crypto";
import type { AudioClip, RecognisedTrack, RecognitionResult } from "@stream-scrobbler/provider-api";
import { nextClipAt, type NextClipSettings } from "../core/next-clip.js";
import { applyObservation, closeStale, emptyPlayState, type Play, type PlayEvent, type PlaySettings, type PlayState } from "../core/plays.js";
import type { PlayRecord, Repository } from "./db/repository.js";
import type { ArtworkLookup } from "./metadata/artwork.js";
import type { TrackQuery } from "./metadata/duration-lookup.js";
import type { ProviderHost } from "./providers/host.js";
import type { LiveStream } from "./twitch/helix.js";
import type { StreamState } from "./twitch/streams.js";

export interface ClipMeta {
  readonly channel?: string;
}

export interface ClipResult {
  readonly outcome: "match" | "no-match" | "error" | "skipped";
  readonly detail?: string;
  readonly retryAt?: number;
  readonly observationId?: string;
  readonly play?: PlayRecord;
  /** UTC ms: the next clip isn't needed before this (absent: use the normal interval). */
  readonly nextClipAt?: number;
  /** Whether the clip's channel was live on Twitch (absent when the clip had no channel). */
  readonly stream?: StreamState["status"];
}

export interface PipelineDeps {
  readonly repo: Repository;
  readonly host: Pick<ProviderHost, "recognise">;
  readonly durations: { lookup(query: TrackQuery): Promise<number | undefined> };
  readonly playSettings: () => PlaySettings;
  /** Album covers: asked for on each match, so they are known before the page is opened. */
  readonly artwork?: Pick<ArtworkLookup, "get">;
  /** Lets clips be spaced out once a song is confirmed; without it the interval never changes. */
  readonly clipSpacing?: () => NextClipSettings;
  /** Live stream lookup per channel; without it plays carry no stream data. */
  readonly streams?: { current(channel: string): Promise<StreamState> };
  /** VOD lookup, started in the background once a play with a stream is confirmed. */
  readonly vods?: { ensure(streamId: string, userId: string): Promise<void> };
  readonly now?: () => number;
  readonly newId?: () => string;
  readonly log?: (level: "debug" | "info" | "warn" | "error", message: string) => void;
}

export class RecognitionPipeline {
  private state: PlayState = emptyPlayState();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly now: () => number;
  private readonly newId: () => string;

  constructor(private readonly deps: PipelineDeps) {
    this.now = deps.now ?? Date.now;
    this.newId = deps.newId ?? randomUUID;
    this.init();
  }

  /** (Re)load open and recently closed plays from the database. */
  init(): void {
    this.state = this.deps.repo.loadEngineState(this.now());
  }

  handleClip(meta: ClipMeta, clip: AudioClip): Promise<ClipResult> {
    return this.serialise(() => this.process(meta, clip));
  }

  /** Close plays that have ended by `now`. Call periodically. */
  tick(now: number = this.now()): Promise<void> {
    return this.serialise(() => {
      const r = closeStale(this.state, now, this.deps.playSettings());
      this.state = r.state;
      this.persist(r.events, {});
      return Promise.resolve();
    });
  }

  private serialise<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async process(meta: ClipMeta, clip: AudioClip): Promise<ClipResult> {
    const outcome = await this.deps.host.recognise(clip);
    if (outcome.kind === "skipped") {
      return { outcome: "skipped", detail: `${outcome.reason}: ${outcome.detail}`, ...(outcome.retryAt !== undefined && { retryAt: outcome.retryAt }) };
    }
    const streamState = meta.channel !== undefined && this.deps.streams ? await this.deps.streams.current(meta.channel) : undefined;
    const stream = streamState?.status === "live" ? streamState.stream : undefined;
    const streamField = streamState ? { stream: streamState.status } : {};
    const observationId = this.newId();
    const clipLengthSec = clip.pcm.length / clip.channels / clip.sampleRate;
    const base = {
      id: observationId,
      providerId: outcome.providerId,
      ...(meta.channel !== undefined && { channel: meta.channel }),
      capturedAt: clip.capturedAt,
      clipLengthSec,
    };
    let result: RecognitionResult = outcome.result;

    if (result.kind === "error") {
      this.deps.repo.insertObservation({ ...base, result });
      return { outcome: "error", observationId, detail: `${result.reason}: ${result.message}`, ...streamField };
    }
    if (result.kind === "match" && result.track.durationSec === undefined) {
      result = { kind: "match", track: await this.withDuration(result.track) };
    }

    const applied = applyObservation(
      this.state,
      { observationId, providerId: outcome.providerId, capturedAt: clip.capturedAt, clipLengthSec, result },
      this.deps.playSettings(),
      this.newId,
    );
    this.state = applied.state;
    this.persist(applied.events, meta, stream);
    const play = applied.events.map((e) => e.play).find((p) => p.observationIds.includes(observationId));
    this.deps.repo.insertObservation({ ...base, result, ...(play && { playId: play.id }) });

    const record = play ? this.deps.repo.getPlay(play.id) : undefined;
    if (record?.confirmed && record.streamId !== null && record.twitchUserId !== null && this.deps.vods) {
      const streamId = record.streamId;
      this.deps.vods.ensure(streamId, record.twitchUserId).catch((e: unknown) => {
        this.deps.log?.("warn", `VOD lookup for stream ${streamId} failed: ${e instanceof Error ? e.message : String(e)}`);
      });
    }
    if (record) this.deps.artwork?.get(record); // queues a lookup if the cover isn't known
    const spacing = this.deps.clipSpacing?.();
    const next = play && spacing ? nextClipAt(play, clipLengthSec, spacing) : undefined;
    return { outcome: result.kind, observationId, ...(record && { play: record }), ...(next !== undefined && { nextClipAt: next }), ...streamField };
  }

  private async withDuration(track: RecognisedTrack): Promise<RecognisedTrack> {
    try {
      const durationSec = await this.deps.durations.lookup({ artist: track.artist, title: track.title });
      return durationSec === undefined ? track : { ...track, durationSec };
    } catch (e) {
      this.deps.log?.("warn", `duration lookup failed: ${e instanceof Error ? e.message : String(e)}`);
      return track;
    }
  }

  /** Save the latest version of every play the events touched. */
  private persist(events: readonly PlayEvent[], meta: ClipMeta, stream?: LiveStream): void {
    const latest = new Map<string, Play>();
    for (const e of events) latest.set(e.play.id, e.play);
    for (const play of latest.values()) {
      this.deps.repo.upsertPlay(play, {
        ...(meta.channel !== undefined && { channel: meta.channel }),
        ...(stream && { stream }),
      });
    }
  }
}
