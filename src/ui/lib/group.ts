/** Groups the list of plays by the broadcast they were heard on. */

export interface GroupablePlay {
  readonly channel: string | null;
  readonly estimatedStart: number;
  readonly streamId: string | null;
  readonly streamStartedAt: number | null;
}

export interface PlayGroup<T> {
  readonly key: string;
  readonly channel: string | null;
  /** When the broadcast began, or undefined if Twitch didn't say. */
  readonly startedAt: number | undefined;
  /** A moment on the day to show. */
  readonly day: number;
  readonly plays: T[];
}

/** Keeps the order of the plays, and of the groups by their first play. Without stream data, a channel's day is a group. */
export function groupByStream<T extends GroupablePlay>(plays: readonly T[]): PlayGroup<T>[] {
  const groups = new Map<string, PlayGroup<T>>();
  for (const p of plays) {
    const key = p.streamId !== null ? `stream ${p.streamId}` : `day ${new Date(p.estimatedStart).toDateString()} ${p.channel ?? ""}`;
    const group = groups.get(key);
    if (group) group.plays.push(p);
    else {
      const startedAt = p.streamId !== null ? (p.streamStartedAt ?? undefined) : undefined;
      groups.set(key, { key, channel: p.channel, startedAt, day: startedAt ?? p.estimatedStart, plays: [p] });
    }
  }
  return [...groups.values()];
}
