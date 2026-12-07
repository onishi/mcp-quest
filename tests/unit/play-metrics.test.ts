import { describe, expect, it } from "vitest";
import type { PlayTimeline } from "../../apps/game/src/env.js";
import { episodePlay, median, playMetrics, verdict } from "../../apps/game/src/play-metrics.js";
import { makeKernel, newCharacter, newPlayer, rid } from "../helpers/world.js";

const T0 = Date.parse("2026-12-05T00:00:00Z");
const at = (min: number) => new Date(T0 + min * 60000).toISOString();

function timeline(over: Partial<PlayTimeline> & { mins?: number[] }): PlayTimeline {
  const { mins = [], ...rest } = over;
  return {
    episode_id: `ep-${Math.random()}`,
    scenario_id: "goblin_village",
    scenario_version: 2,
    status: "completed",
    outcome: "success",
    turn: mins.length,
    started_at: at(0),
    completed_at: mins.length ? at(mins[mins.length - 1]!) : null,
    account_name: "p",
    character_name: "c",
    rating: null,
    rating_comment: null,
    action_times: mins.map(at),
    ...rest,
  };
}

describe("play metrics", () => {
  it("counts gaps up to 15 minutes as play and longer gaps as breaks", () => {
    // start 0, actions at 2, 5, 12, then a 2-hour break, then 130, 133
    const p = episodePlay(timeline({ mins: [2, 5, 12, 130, 133] }), T0);
    expect(p.actions).toBe(5);
    expect(p.play_minutes).toBe(15); // 2+3+7 + 3
    expect(p.sessions).toBe(2);
    expect(p.elapsed_minutes).toBe(133);
  });

  it("flags in-progress adventures idle for 3+ days as stale", () => {
    const open = timeline({ status: "paused", outcome: null, completed_at: null, mins: [1] });
    expect(episodePlay(open, T0 + 3 * 86400000 + 60001).stale).toBe(true);
    expect(episodePlay(open, T0 + 86400000).stale).toBe(false);
    expect(episodePlay({ ...open, status: "completed" }, T0 + 10 * 86400000).stale).toBe(false);
  });

  it("summarizes completed adventures against the spec targets", () => {
    const every = (n: number, step: number) => Array.from({ length: n }, (_, i) => (i + 1) * step);
    const m = playMetrics(
      [
        timeline({ mins: every(12, 2), rating: 5 }), // 24 min, 12 actions: both on target
        timeline({ mins: every(5, 2), outcome: "withdrawn", rating: 2 }), // 10 min, 5 actions
        timeline({ mins: every(15, 2), scenario_id: "lying_merchant" }), // 30 min, 15 actions
        timeline({ status: "active", outcome: null, completed_at: null, mins: [1] }),
      ],
      T0,
    );
    expect(m.summary).toMatchObject({
      completed: 3,
      in_progress: 1,
      median_play_minutes: 24,
      median_actions: 12,
      within_target_minutes: 66.7,
      within_target_actions: 66.7,
      withdrawn_rate: 33.3,
      outcomes: { success: 2, withdrawn: 1 },
      rated: 2,
      average_rating: 3.5,
    });
    expect(m.scenarios.map((s) => [s.scenario_id, s.completed])).toEqual([
      ["goblin_village", 2],
      ["lying_merchant", 1],
    ]);
    expect(median([])).toBeNull();
    expect(median([1, 4])).toBe(2.5);
  });

  it("scorecard judges a scenario only with enough completed plays and names what is off", () => {
    const every = (n: number, step: number) => Array.from({ length: n }, (_, i) => (i + 1) * step);
    const good = Array.from({ length: 3 }, () => timeline({ mins: every(12, 2), rating: 4 }));
    const m = playMetrics([...good, timeline({ scenario_id: "last_drink", mins: every(12, 2) })], T0);
    expect(m.scenarios.find((s) => s.scenario_id === "goblin_village")?.verdict).toEqual({ status: "ok", issues: [] });
    expect(m.scenarios.find((s) => s.scenario_id === "last_drink")?.verdict.status).toBe("sample");

    const bad = playMetrics(
      [
        timeline({ mins: every(4, 1), outcome: "withdrawn", rating: 2 }),
        timeline({ mins: every(4, 1), outcome: "withdrawn", rating: 3 }),
        timeline({ mins: every(4, 1), rating: 3 }),
      ],
      T0,
    ).scenarios[0]!;
    expect(bad.verdict.status).toBe("check");
    expect(bad.verdict.issues.join(" ")).toMatch(/短い.*行動が少ない.*撤退が多い.*評価が低い/);
    expect(verdict({ ...bad, median_play_minutes: 45, median_actions: 20, withdrawn_rate: 0, average_rating: 5 }).issues).toEqual([
      "長い（中央値 45 分）",
      "行動が多い（中央値 20 回）",
    ]);
  });

  it("collects rating comments per scenario with the version played", () => {
    const m = playMetrics(
      [timeline({ mins: [1], rating: 5, rating_comment: "楽しかった" }), timeline({ mins: [1], scenario_version: 1 })],
      T0,
    );
    const g = m.scenarios[0]!;
    expect(g.versions).toEqual([1, 2]);
    expect(g.comments).toEqual([{ at: at(1), version: 2, rating: 5, text: "楽しかった" }]);
  });

  it("the kernel exposes action timestamps per episode without payloads", () => {
    let now = new Date("2026-12-05T00:00:00Z");
    const { kernel } = makeKernel({ now: () => now });
    const acc = newPlayer(kernel);
    const chr = newCharacter(kernel, acc);
    const ep = (kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: "goblin_village", request_id: rid() }) as any) as { episode_id: string; turn?: number };
    now = new Date("2026-12-05T00:03:00Z");
    kernel.call(acc, "act", { episode_id: ep.episode_id, action_id: "withdraw", parameters: {}, expected_turn: ep.turn ?? 0, request_id: rid() });
    const plays = kernel.consoleSnapshot().plays;
    expect(plays).toHaveLength(1);
    expect(plays[0]).toMatchObject({ episode_id: ep.episode_id, scenario_version: 3, status: "completed", outcome: "withdrawn", rating_comment: null, action_times: ["2026-12-05T00:03:00.000Z"] });
    kernel.call(acc, "rate_adventure", { episode_id: ep.episode_id, score: 4, comment: "短すぎた" });
    expect(kernel.consoleSnapshot().plays[0]).toMatchObject({ rating: 4, rating_comment: "短すぎた" });
    expect(Object.keys(plays[0]!)).not.toContain("payload");
    expect(JSON.stringify(plays)).not.toContain("rng_seed");
    const m = playMetrics(kernel.consoleSnapshot().plays as PlayTimeline[], Date.parse("2026-12-05T00:10:00Z"));
    expect(m.plays[0]).toMatchObject({ actions: 1, play_minutes: 3, sessions: 1 });
  });
});
