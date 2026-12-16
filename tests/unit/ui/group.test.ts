import { describe, expect, it } from "vitest";
import { groupByStream, type GroupablePlay } from "../../../src/ui/lib/group.js";

const at = (day: number, hour: number) => new Date(2026, 11, day, hour).getTime();
const play = (o: Partial<GroupablePlay>): GroupablePlay => ({ channel: "chan", estimatedStart: at(14, 20), streamId: null, streamStartedAt: null, ...o });

describe("groupByStream", () => {
  it("groups by broadcast, even past midnight or mixed with another channel", () => {
    const s1 = { streamId: "s1", streamStartedAt: at(14, 19) };
    const a = play({ ...s1, estimatedStart: at(15, 1) });
    const other = play({ channel: "other", streamId: "s2", estimatedStart: at(14, 23) });
    const b = play({ ...s1, estimatedStart: at(14, 22) });
    expect(groupByStream([a, other, b])).toEqual([
      { key: "stream s1", channel: "chan", startedAt: at(14, 19), day: at(14, 19), plays: [a, b] },
      { key: "stream s2", channel: "other", startedAt: undefined, day: at(14, 23), plays: [other] },
    ]);
  });
  it("falls back to the channel and day", () => {
    const groups = groupByStream([play({ estimatedStart: at(15, 9) }), play({}), play({ channel: null }), play({ estimatedStart: at(14, 9) })]);
    expect(groups.map((g) => [g.channel, g.plays.length])).toEqual([["chan", 1], ["chan", 2], [null, 1]]);
  });
  it("has no groups for no plays", () => {
    expect(groupByStream([])).toEqual([]);
  });
});
