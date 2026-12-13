import { describe, expect, it } from "vitest";
import { runDaily } from "../../apps/evolution/src/daily.js";
import { BudgetLedger } from "../../apps/evolution/src/ledger.js";
import { draftScenario, scenarioPrompt, type ScenarioBrief } from "../../apps/evolution/src/scenario.js";
import { eldiaWorld } from "@mcp-quest/world";
import { makeKernel, newCharacter, newPlayer } from "../helpers/world.js";
import { memorySql } from "../helpers/sqlite.js";

const DAY = "2026-12-10";
const secrets = [
  ...eldiaWorld.npcs.flatMap((n) => [...n.secrets, ...n.goals, ...n.fears]),
  ...eldiaWorld.facts.filter((f) => f.visibility === "secret").map((f) => f.text),
].filter((x) => x.length >= 6);

function world() {
  let now = new Date("2026-12-10T03:00:00Z");
  const { kernel } = makeKernel({ now: () => now });
  now = new Date("2026-12-10T19:30:00Z"); // the next morning (world day 2026-12-11)
  return kernel;
}

/** A small, valid, dice-free-solvable draft for the brief's region. */
function goodDraft(brief: any, patch: (s: any) => void = () => {}) {
  const loc = brief.locations[0].id;
  const npc = brief.npcs[0];
  const scenario: any = {
    title: "なくした鍵",
    kind: "investigation",
    difficulty: 1,
    targetTurns: 10,
    maxTurns: 18,
    region: brief.region,
    hook: `${npc.name}が困った顔で言った。「倉の鍵をなくしてしまって」`,
    publicSummary: "倉の鍵がなくなった。日が暮れる前に見つける。",
    gmNotes: "鍵は井戸端の石の下。",
    tags: ["lost_key"],
    eligibility: { minLevel: 1, requiresFacts: [], forbidsFacts: [] },
    uniqueness: "unique_per_character",
    dependencies: [{ entity: npc.id, predicate: "alive" }],
    objectives: [{ id: "o_key", text: "鍵を見つける", required: true, doneWhen: { any: [{ flag: "found" }, { flag: "new_lock" }] } }],
    initialNode: "a",
    nodes: [
      { id: "a", name: "店先", location: loc, description: "店先。", targets: [{ id: "owner", name: npc.name, kind: "npc", entity: npc.id, description: "困っている。" }], exits: [{ to: "b", label: "井戸端へ" }] },
      { id: "b", name: "井戸端", location: loc, description: "井戸端。", targets: [{ id: "stone", name: "平たい石", kind: "feature", description: "苔むした石。" }], exits: [{ to: "a", label: "店先へ" }] },
    ],
    clues: [{ id: "c_stone", text: "石の下に何か光るものがある。" }],
    clocks: [{ id: "dusk", name: "日暮れ", max: 4, onFull: [{ op: "set_flag", id: "dusk" }] }],
    enemies: [],
    triggers: [
      { id: "t_owner", action: "talk", target: "owner", once: true, text: "「井戸端で落としたかもしれない」", effects: [{ op: "reveal_clue", id: "c_stone" }] },
      { id: "t_stone", action: "interact", target: "stone", option: "lift", label: "石を持ち上げる", once: true, when: { clue: "c_stone" }, text: "鍵があった。", effects: [{ op: "set_flag", id: "found" }] },
      { id: "t_lock", action: "attempt", target: "owner", gmHint: "新しい錠を付ける", accepts: [{ skill: "lore", difficulty: 13 }], onSuccess: [{ op: "set_flag", id: "new_lock" }], onFailure: [{ op: "advance_clock", id: "dusk", amount: 1 }] },
    ],
    hints: [],
    resolutions: [
      { id: "r_found", when: { flag: "found" }, outcome: "success", title: "見つかった鍵", epilogue: "鍵は戻った。", rewards: { xp: 30, gold: 5, items: [] }, worldEffects: [{ op: "set_fact", fact: "fact_gen_key_found" }] },
      { id: "r_lock", when: { flag: "new_lock" }, outcome: "success", title: "新しい錠", epilogue: "錠を替えた。", rewards: { xp: 30, gold: 5, items: [] }, worldEffects: [{ op: "set_fact", fact: "fact_gen_new_lock" }] },
      { id: "r_dusk", when: { flag: "dusk" }, outcome: "partial", title: "日暮れ", epilogue: "見つからなかった。", rewards: { xp: 10, gold: 0, items: [] } },
      { id: "r_withdraw", when: { flag: "withdrawn" }, outcome: "withdrawn", title: "手を引く", epilogue: "手を引いた。" },
      { id: "r_timeout", when: { flag: "timeout" }, outcome: "partial", title: "時間切れ", epilogue: "時間切れ。" },
      { id: "r_down", when: { flag: "down" }, outcome: "failure", title: "倒れる", epilogue: "倒れた。" },
      { id: "r_dep_lost", when: { flag: "dependency_lost" }, outcome: "partial", title: "いない", epilogue: "依頼人がいない。" },
    ],
    fallbackPolicy: [
      { when: "turn_limit", mode: "conclude", resolution: "r_timeout" },
      { when: "character_down", mode: "conclude", resolution: "r_down" },
      { when: "dependency_lost", mode: "conclude", resolution: "r_dep_lost", followup: "daily_request" },
    ],
    impactLimits: { maxXp: 45, maxGold: 20 },
  };
  patch(scenario);
  return JSON.stringify({
    facts: [
      { id: "fact_gen_key_found", text: "なくした倉の鍵が、井戸端の石の下から見つかった。" },
      { id: "fact_gen_new_lock", text: "倉の錠が新しいものに替えられた。" },
    ],
    scenario,
  });
}

describe("LLM scenario drafts (phase 4, 4-5)", () => {
  it("the brief picks a region and holds public material only (no secrets, no scenario internals)", () => {
    const kernel = world();
    const brief = kernel.scenarioBrief(DAY) as any;
    expect(brief.draft_id).toBe("gen_20261210");
    expect(["riefen", "weide"]).toContain(brief.region);
    expect(brief.npcs.length).toBeGreaterThan(0);
    const text = JSON.stringify(brief);
    for (const s of secrets) expect(text).not.toContain(s);
    for (const k of ["triggers", "resolutions", "gmNotes", "secrets", "goals", "fears", "rng_seed"]) expect(text).not.toContain(`"${k}"`);
    // the prompt carries the same material
    const prompt = scenarioPrompt(brief as ScenarioBrief);
    for (const s of secrets) expect(prompt).not.toContain(s);
    expect(prompt).toContain(brief.npcs[0].id);
  });

  it("a valid draft is stored for the console only: never registered, never offered to players", async () => {
    const kernel = world();
    const brief = kernel.scenarioBrief(DAY) as any;
    const r = (await kernel.dailyScenarioDraft(DAY, { text: "```json\n" + goodDraft(brief) + "\n```", model: "gemini-test", used_tokens: 9000 })) as any;
    expect(r.errors).toEqual([]);
    expect(r).toMatchObject({ status: "valid", title: "なくした鍵", region: brief.region, draft_id: "gen_20261210", model: "gemini-test", used_tokens: 9000 });
    expect(r.draft.scenario.id).toBe("gen_20261210"); // the id is the Kernel's, not the model's
    expect((kernel.consoleSnapshot() as any).scenario_drafts[0]).toMatchObject({ status: "valid", title: "なくした鍵" });
    const acc = newPlayer(kernel);
    const chr = newCharacter(kernel, acc, "warrior");
    const list = (kernel.call(acc, "get_adventures", { character_id: chr }) as any).adventures as any[];
    expect(list.some((a) => a.adventure_id === "gen_20261210")).toBe(false);
    expect(JSON.stringify(kernel.publicSnapshot())).not.toContain("なくした鍵");
    // idempotent
    expect(await kernel.dailyScenarioDraft(DAY, { text: "{}" })).toMatchObject({ status: "valid", replayed: true });
  });

  it("rejects drafts that would change canon they do not own, change NPCs, or cannot open now", async () => {
    for (const [patch, expected] of [
      [(s: any) => (s.resolutions[0].worldEffects = [{ op: "set_fact", fact: "fact_weide_flood_greta_lost" }]), "may set only their own new facts"],
      [(s: any) => s.resolutions[0].worldEffects.push({ op: "set_entity_status", entity: s.dependencies[0].entity, status: "dead" }), "must not change NPCs"],
      [(s: any) => (s.eligibility.requiresFacts = ["fact_weide_ferry_vacant"]), "cannot start it now"],
      [(s: any) => (s.eligibility.minLevel = 3), "cannot start it now"],
      [(s: any) => (s.region = s.region === "weide" ? "riefen" : "weide"), "region must be"],
      [(s: any) => (s.resolutions = s.resolutions.filter((r: any) => r.id !== "r_withdraw")), "withdrawn resolution"],
    ] as Array<[(s: any) => void, string]>) {
      const kernel = world();
      const brief = kernel.scenarioBrief(DAY) as any;
      const r = (await kernel.dailyScenarioDraft(DAY, { text: goodDraft(brief, patch) })) as any;
      expect(r.status).toBe("rejected");
      expect(r.errors.join("\n")).toContain(expected);
    }
  });

  it("keeps the raw text of something that is not a draft at all, and records why there was no draft", async () => {
    const k1 = world();
    const bad = (await k1.dailyScenarioDraft(DAY, { text: "すみません、書けませんでした" })) as any;
    expect(bad).toMatchObject({ status: "rejected", draft: null, raw: "すみません、書けませんでした" });
    expect(bad.errors[0]).toContain("not valid JSON");
    const k2 = world();
    expect(await k2.dailyScenarioDraft(DAY, { reason: "catch-up day" })).toMatchObject({ status: "none", reason: "catch-up day", draft: null });
  });

  it("evolution drafts only for the newest day, asks for JSON, and spends from the scenario pool, not the newspaper's", async () => {
    let t = new Date("2026-12-10T19:30:00Z");
    const ledger = new BudgetLedger(memorySql(), 100, () => t, 30000);
    ledger.init();
    const calls: any[] = [];
    const fetchFn = (async (_url: string, init: RequestInit) => {
      calls.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "{}" }] } }], usageMetadata: { totalTokenCount: 12000 } }), { status: 200 });
    }) as unknown as typeof fetch;
    const kernel = world();
    const brief = kernel.scenarioBrief(DAY) as unknown as ScenarioBrief;
    const cfg = { apiKey: "k", model: "gemini-test", dailyTokenBudget: 30000 };
    expect(await draftScenario(cfg, ledger, "eldia", brief, false, fetchFn)).toEqual({ reason: "catch-up day" });
    expect(calls).toHaveLength(0);
    const d = await draftScenario(cfg, ledger, "eldia", brief, true, fetchFn);
    expect(d).toMatchObject({ text: "{}", used_tokens: 12000 });
    expect(calls[0].generationConfig.responseMimeType).toBe("application/json");
    expect(ledger.spentToday("scenario")).toBe(12000);
    expect(ledger.spentToday()).toBe(0); // the newspaper's 100 tokens are untouched
    expect(ledger.reserve("eldia:2026-12-10:news", "edit", "m", 100)).toEqual({ ok: true });
    // a second draft the same day would not fit the remaining scenario pool
    expect(await draftScenario(cfg, ledger, "eldia", { ...brief, world_day: "2026-12-09" }, true, fetchFn)).toMatchObject({ reason: expect.stringContaining("llm budget") });
    void t;
  });

  it("runs as the last daily job and never blocks the day", async () => {
    let now = new Date("2026-12-10T03:00:00Z");
    const { kernel } = makeKernel({ now: () => now });
    newCharacter(kernel, newPlayer(kernel));
    now = new Date("2026-12-10T19:30:00Z");
    const wrap = async (fn: () => unknown) => {
      try {
        return { ok: true, result: (await fn()) as any };
      } catch (e: any) {
        return { ok: false, error: { code: e.code ?? "X", message: e.message } };
      }
    };
    const gate = {
      pendingDays: () => wrap(() => kernel.dailyPendingDays()),
      snapshot: (d: string) => wrap(() => kernel.dailySnapshot(d)),
      report: (d: string) => wrap(() => kernel.dailyReport(d)),
      news: (d: string, x: any) => wrap(() => kernel.dailyNews(d, x)),
      adventures: (d: string) => wrap(() => kernel.dailyAdventures(d)),
      inventory: (d: string) => wrap(() => kernel.dailyInventory(d)),
      consequence: (d: string) => wrap(() => kernel.dailyConsequence(d)),
      scenarioBrief: (d: string) => wrap(() => kernel.scenarioBrief(d)),
      scenarioDraft: (d: string, x: any) => wrap(() => kernel.dailyScenarioDraft(d, x)),
      ensembleSource: (d: string) => wrap(() => kernel.ensembleSource(d)),
      ensemble: (d: string, x: any) => wrap(() => kernel.dailyEnsemble(d, x)),
    };
    const failing = await runDaily(gate, () => {}, undefined, async () => {
      throw new Error("model down");
    });
    expect(failing.failed).toEqual([]);
    expect((kernel.consoleSnapshot() as any).scenario_drafts[0]).toMatchObject({ world_day: DAY, status: "none", reason: "editor Error" });
    expect(kernel.dailyPendingDays()).toEqual([]);
  });
});
