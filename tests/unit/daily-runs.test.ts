import { describe, expect, it } from "vitest";
import { reviseScenario, type DevelopmentCheckpoint } from "../../apps/evolution/src/development-job.js";
import { runDaily, type DailyGateApi } from "../../apps/evolution/src/daily.js";
import { makeKernel, newCharacter, newPlayer, rid } from "../helpers/world.js";

function expectCode(fn: () => unknown, code: string) {
  try {
    fn();
  } catch (e: any) {
    expect(e.code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

/** The evolution side talks to the Kernel the way DailyGate → World DO does: RpcResult wrapping. */
function gateFor(kernel: any, failDay?: string): DailyGateApi {
  const wrap = async <T>(fn: () => T) => {
    try {
      return { ok: true, result: fn() };
    } catch (e: any) {
      return { ok: false, error: { code: e.code ?? "TEMPORARY_UNAVAILABLE", message: e.message } };
    }
  };
  return {
    pendingDays: () => wrap(() => kernel.dailyPendingDays()),
    snapshot: (day: string) => wrap(() => {
      if (day === failDay) throw new Error("boom");
      return kernel.dailySnapshot(day);
    }),
    report: (day: string) => wrap(() => kernel.dailyReport(day)),
    news: (day: string, draft: any) => wrap(() => kernel.dailyNews(day, draft)),
    adventures: (day: string) => wrap(() => kernel.dailyAdventures(day)),
    inventory: (day: string) => wrap(() => kernel.dailyInventory(day)),
    consequence: (day: string) => wrap(() => kernel.dailyConsequence(day)),
    scenarioBrief: (day: string) => wrap(() => kernel.scenarioBrief(day)),
    ensembleSource: (day: string) => wrap(() => kernel.ensembleSource(day)),
    ensemble: (day: string, draft: any) => wrap(() => kernel.dailyEnsemble(day, draft)),
    triageSource: (day: string) => wrap(() => kernel.triageSource(day)),
    triage: (day: string, draft: any) => wrap(() => kernel.dailyTriage(day, draft)),
    scenarioDraft: async (day: string, draft: any) => {
      try {
        return { ok: true, result: (await kernel.dailyScenarioDraft(day, draft)) as any };
      } catch (e: any) {
        return { ok: false, error: { code: e.code ?? "TEMPORARY_UNAVAILABLE", message: e.message } };
      }
    },
  };
}

describe("daily runs (phase 3, 3-1)", () => {
  it("continues play and daily jobs after an isolated development startup failure", async () => {
    let now = new Date("2026-12-10T03:00:00Z");
    const { kernel } = makeKernel({ now: () => now });
    const state: DevelopmentCheckpoint = {
      task: { taskId: "fixture", baseCommit: "a".repeat(40), path: "world/scenarios/test.json", handoff: "" },
      attempts: [], reason: "pending", next: "resume",
    };
    await expect(reviseScenario({
      task: state.task, state, runId: "fixture:2026-12-10:development", deadline: Date.now() + 10_000,
      tokens: 160_000,
      source: async () => { throw new Error("container startup failed"); },
      validate: async () => { throw new Error("unexpected validation"); },
      save: async () => {},
      ledger: { reserve: async () => { throw new Error("unexpected reservation"); }, settle: async () => {} },
      transport: async () => { throw new Error("unexpected transport"); },
    })).rejects.toThrow("container startup failed");

    newCharacter(kernel, newPlayer(kernel));
    now = new Date("2026-12-11T03:00:00Z");
    const daily = await runDaily(gateFor(kernel), () => {});
    expect(daily.failed).toEqual([]);
    expect(daily.done).toMatchObject([{ day: "2026-12-10", events: 1 }]);
  });

  it("snapshots finished days once, and a rerun changes nothing", async () => {
    let now = new Date("2026-12-10T03:00:00Z"); // world day 2026-12-10 (JST 12:00)
    const { kernel } = makeKernel({ now: () => now });
    const acc = newPlayer(kernel);
    newCharacter(kernel, acc); // one event on 2026-12-10
    expect(kernel.dailyPendingDays()).toEqual([]); // the world began today: no finished day yet
    now = new Date("2026-12-12T20:00:00Z"); // world day 2026-12-13 (JST 05:00)
    expect(kernel.dailyPendingDays()).toEqual(["2026-12-10", "2026-12-11", "2026-12-12"]);

    const logs: string[] = [];
    const first = await runDaily(gateFor(kernel), (l) => logs.push(l));
    expect(first.failed).toEqual([]);
    expect(first.done.map((d) => d.day)).toEqual(["2026-12-10", "2026-12-11", "2026-12-12"]);
    expect(first.done[0]).toMatchObject({ replayed: false, events: 1 });
    expect(first.done[1]).toMatchObject({ events: 0 });
    const rows = () => kernel.sql.all<any>("SELECT run_id, status, result FROM daily_runs ORDER BY world_day, job DESC");
    const before = JSON.stringify(rows());
    const w = kernel.world.id;
    expect(rows().map((r) => r.run_id)).toEqual(
      ["2026-12-10", "2026-12-11", "2026-12-12"].flatMap((d) => [`${w}:${d}:triage`, `${w}:${d}:snapshot`, `${w}:${d}:scenario_draft`, `${w}:${d}:report`, `${w}:${d}:news`, `${w}:${d}:inventory`, `${w}:${d}:ensemble`, `${w}:${d}:consequence`, `${w}:${d}:adventures`]),
    );
    expect(first.done.every((d) => d.quiet)).toBe(true);

    // Rerun (cron retried, or an operator ran it again): nothing pending, nothing written.
    expect(kernel.dailyPendingDays()).toEqual([]);
    const second = await runDaily(gateFor(kernel));
    expect(second.days).toEqual([]);
    // Even an explicit snapshot of a done day only returns the first result.
    const again = kernel.dailySnapshot("2026-12-10") as any;
    expect(again).toMatchObject({ replayed: true, events: 1 });
    expect(JSON.stringify(rows())).toBe(before);
    expect(logs.some((l) => l.includes("2026-12-10"))).toBe(true);
  });

  it("counts public facts established on the day, not the initial setting", async () => {
    let now = new Date("2026-12-10T03:00:00Z");
    const { kernel } = makeKernel({ now: () => now });
    kernel.sql.run(
      "INSERT OR REPLACE INTO facts (id, text, status, visibility, established_at) VALUES ('fact_weide_road_open', 'x', 'established', 'public', ?)",
      now.toISOString(),
    );
    kernel.sql.run(
      "INSERT OR REPLACE INTO facts (id, text, status, visibility, established_at) VALUES ('fact_ulrich_paid_bandits', 'x', 'established', 'secret', ?)",
      now.toISOString(),
    );
    now = new Date("2026-12-11T03:00:00Z");
    expect((kernel.dailySnapshot("2026-12-10") as any).public_facts_established).toBe(1);
  });

  it("refuses unfinished or malformed days", () => {
    const now = new Date("2026-12-10T03:00:00Z");
    const { kernel } = makeKernel({ now: () => now });
    expectCode(() => kernel.dailySnapshot("2026-12-10"), "INVALID_INPUT");
    expectCode(() => kernel.dailySnapshot("2026-12-11"), "INVALID_INPUT");
    expectCode(() => kernel.dailySnapshot("2026-02-30"), "INVALID_INPUT");
    expectCode(() => kernel.dailySnapshot("yesterday"), "INVALID_INPUT");
    expect(kernel.sql.all("SELECT 1 FROM daily_runs")).toHaveLength(0);
  });

  it("a failed day stays pending for the next run, and later days still run", async () => {
    let now = new Date("2026-12-10T03:00:00Z");
    const { kernel } = makeKernel({ now: () => now });
    newCharacter(kernel, newPlayer(kernel));
    now = new Date("2026-12-12T20:00:00Z");
    const r = await runDaily(gateFor(kernel, "2026-12-11"), () => {});
    expect(r.failed.map((f) => f.day)).toEqual(["2026-12-11"]);
    expect(r.done.map((d) => d.day)).toEqual(["2026-12-10", "2026-12-12"]);
    expect(kernel.dailyPendingDays()).toEqual(["2026-12-11"]);
    const retry = await runDaily(gateFor(kernel), () => {});
    expect(retry.done.map((d) => d.day)).toEqual(["2026-12-11"]);
    expect(kernel.dailyPendingDays()).toEqual([]);
  });

  it("looks back at most 7 days after a long outage", () => {
    let now = new Date("2026-11-01T03:00:00Z");
    const { kernel } = makeKernel({ now: () => now });
    newCharacter(kernel, newPlayer(kernel));
    now = new Date("2026-12-10T03:00:00Z");
    const days = kernel.dailyPendingDays();
    expect(days).toHaveLength(7);
    expect(days[0]).toBe("2026-12-03");
    expect(days.at(-1)).toBe("2026-12-09");
  });

  it("does not touch play: adventures and credits are unaffected", async () => {
    let now = new Date("2026-12-10T03:00:00Z");
    const { kernel } = makeKernel({ now: () => now });
    const acc = newPlayer(kernel);
    const chr = newCharacter(kernel, acc);
    const ep = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: "goblin_village", request_id: rid() }) as any;
    now = new Date("2026-12-11T03:00:00Z");
    const budget = JSON.stringify(kernel.playBudget(acc));
    await runDaily(gateFor(kernel), () => {});
    expect(JSON.stringify(kernel.playBudget(acc))).toBe(budget);
    expect((kernel.call(acc, "observe", { episode_id: ep.episode_id }) as any).turn).toBe(ep.turn);
  });

  it("reports the public canon of the day in fixed form, with what it replaced, and a quiet day as quiet", async () => {
    let now = new Date("2026-12-10T03:00:00Z");
    const { kernel } = makeKernel({ now: () => now });
    const acc = newPlayer(kernel, "秘密の表示名");
    kernel.call(acc, "create_character", { name: "秘密のキャラ名", race: "human", class: "warrior", request_id: rid() });
    // Write the facts table the way an ending does (the endings themselves are covered by the scenario tests).
    const ts = now.toISOString();
    kernel.sql.run("INSERT OR REPLACE INTO facts (id, text, status, visibility, source_event_ids, established_at) VALUES ('fact_highway_bandits_driven', '街道で行商人を脅していた盗賊の一味が追い払われた。', 'established', 'public', '[\"evt_1\"]', ?)", ts);
    kernel.sql.run("INSERT OR REPLACE INTO facts (id, text, status, visibility, source_event_ids, established_at, superseded_by) VALUES ('fact_highway_bandits', '街道には、行商人から金を巻き上げる盗賊の一味がいる。', 'superseded', 'public', '[]', ?, 'fact_highway_bandits_driven')", ts);
    kernel.sql.run("INSERT OR REPLACE INTO facts (id, text, status, visibility, source_event_ids, established_at) VALUES ('fact_ulrich_paid_bandits', '秘密の事実', 'established', 'secret', '[]', ?)", ts);
    now = new Date("2026-12-12T03:00:00Z");
    const r = kernel.dailyReport("2026-12-10") as any;
    expect(r.quiet).toBe(false);
    expect(r.items.map((i: any) => i.fact_id)).toEqual(["fact_highway_bandits_driven"]); // the replaced one appears only as "previously"
    expect(r.items[0].replaced).toEqual(["街道には、行商人から金を巻き上げる盗賊の一味がいる。"]);
    expect(r.items[0].source_event_ids).toEqual(["evt_1"]);
    expect(r.text).toBe("・街道で行商人を脅していた盗賊の一味が追い払われた。（以前は「街道には、行商人から金を巻き上げる盗賊の一味がいる。」）");
    const all = JSON.stringify(r);
    for (const hidden of ["秘密の事実", "秘密の表示名", "秘密のキャラ名", acc]) expect(all).not.toContain(hidden);
    const quiet = kernel.dailyReport("2026-12-11") as any;
    expect(quiet).toMatchObject({ quiet: true, items: [], text: "静かな一日だった。" });
    // The first report stays, even if canon changes later (it is the record of that day).
    kernel.sql.run("UPDATE facts SET text = 'changed' WHERE id = 'fact_highway_bandits_driven'");
    expect((kernel.dailyReport("2026-12-10") as any)).toMatchObject({ replayed: true, text: r.text });
  });

  it("a day stays pending until every daily job is done", async () => {
    let now = new Date("2026-12-10T03:00:00Z");
    const { kernel } = makeKernel({ now: () => now });
    newCharacter(kernel, newPlayer(kernel));
    now = new Date("2026-12-11T03:00:00Z");
    kernel.dailySnapshot("2026-12-10");
    expect(kernel.dailyPendingDays()).toEqual(["2026-12-10"]);
    kernel.dailyReport("2026-12-10");
    expect(kernel.dailyPendingDays()).toEqual(["2026-12-10"]);
    kernel.dailyNews("2026-12-10");
    expect(kernel.dailyPendingDays()).toEqual(["2026-12-10"]);
    kernel.dailyAdventures("2026-12-10");
    expect(kernel.dailyPendingDays()).toEqual(["2026-12-10"]);
    kernel.dailyInventory("2026-12-10");
    expect(kernel.dailyPendingDays()).toEqual(["2026-12-10"]);
    kernel.dailyConsequence("2026-12-10");
    expect(kernel.dailyPendingDays()).toEqual(["2026-12-10"]);
    await kernel.dailyScenarioDraft("2026-12-10");
    expect(kernel.dailyPendingDays()).toEqual(["2026-12-10"]);
    kernel.dailyEnsemble("2026-12-10");
    expect(kernel.dailyPendingDays()).toEqual(["2026-12-10"]);
    kernel.dailyTriage("2026-12-10");
    expect(kernel.dailyPendingDays()).toEqual([]);
  });
});
