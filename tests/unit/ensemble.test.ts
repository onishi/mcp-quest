import { describe, expect, it } from "vitest";
import { runDaily } from "../../apps/evolution/src/daily.js";
import { draftEnsemble, ensemblePrompt, type EnsembleSource } from "../../apps/evolution/src/ensemble.js";
import { BudgetLedger } from "../../apps/evolution/src/ledger.js";
import { eldiaWorld } from "@mcp-quest/world";
import { makeKernel, newPlayer, rid } from "../helpers/world.js";
import { memorySql } from "../helpers/sqlite.js";

const fact = (id: string) => eldiaWorld.facts.find((f) => f.id === id)!;
const SUNDAY = "2026-12-13";

/** A week where the ferry was left on Friday and a newcomer had Nele take it over on Saturday. */
function week() {
  let now = new Date("2026-12-11T03:00:00Z");
  const { kernel } = makeKernel({ now: () => now });
  kernel.sql.run(
    "INSERT INTO facts (id, text, status, visibility, source_event_ids, established_at) VALUES ('fact_greta_left_ferry', ?, 'established', 'public', '[]', ?)",
    fact("fact_greta_left_ferry").text,
    now.toISOString(),
  );
  now = new Date("2026-12-11T19:30:00Z"); // Saturday 2026-12-12, 04:30 JST
  kernel.dailyConsequence("2026-12-11");
  const acc = newPlayer(kernel, "ミルドレッド");
  const chr = (kernel.call(acc, "create_character", { name: "ヴォルフガング", race: "human", class: "warrior", request_id: rid() }) as any).character.character_id;
  const s = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: "weide_ferry_successor", request_id: rid() }) as any;
  let turn = s.turn;
  const go = (action_id: string, parameters: Record<string, string>) => {
    const r = kernel.call(acc, "act", { episode_id: s.episode_id, action_id, parameters, expected_turn: turn, request_id: rid() }) as any;
    turn = r.turn;
    return r;
  };
  go("talk", { target_id: "ines" });
  go("move", { to: "ferry" });
  go("investigate", { target_id: "hut" });
  go("move", { to: "town" });
  expect(go("interact", { target_id: "nele", option_id: "show_marks" }).progress.episode_complete).toBe(true);
  return { kernel, setNow: (d: Date) => (now = d) };
}

function gateFor(kernel: any) {
  const wrap = async (fn: () => unknown) => {
    try {
      return { ok: true, result: (await fn()) as any };
    } catch (e: any) {
      return { ok: false, error: { code: e.code ?? "X", message: e.message } };
    }
  };
  return {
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
    triageSource: (d: string) => wrap(() => kernel.triageSource(d)),
    triage: (d: string, x: any) => wrap(() => kernel.dailyTriage(d, x)),
  };
}

describe("weekly ensemble story (phase 4, 4-6)", () => {
  it("on Sunday the week's canon and adventure log become one story, checked and kept for the console only", async () => {
    const { kernel, setNow } = week();
    setNow(new Date("2026-12-13T19:30:00Z")); // Monday 04:30 JST: Saturday and Sunday are finished
    const ledger = new BudgetLedger(memorySql(), 0, () => new Date("2026-12-13T19:30:00Z"), 0, 10000);
    ledger.init();
    const prompts: string[] = [];
    const fetchFn = (async (_u: string, init: RequestInit) => {
      const prompt = JSON.parse(String(init.body)).contents[0].parts[0].text as string;
      prompts.push(prompt);
      const story = `渡しの週\n${fact("fact_weide_ferry_vacant").text}だが翌日、ある冒険者が柳の枝亭の女将に頼まれて動いた。${fact("fact_weide_ferry_nele").text}`;
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: story }] } }], usageMetadata: { totalTokenCount: 2500 } }), { status: 200 });
    }) as unknown as typeof fetch;
    const cfg = { apiKey: "k", model: "gemini-test", dailyTokenBudget: 10000 };
    const run = await runDaily(gateFor(kernel), () => {}, undefined, undefined, (_d, src, latest) => draftEnsemble(cfg, ledger, src as unknown as EnsembleSource, latest, fetchFn));
    expect(run.failed).toEqual([]);
    expect(prompts).toHaveLength(1); // Sunday only, once
    expect(prompts[0]).toContain(fact("fact_weide_ferry_nele").text);
    expect(prompts[0]).toContain("渡しを継ぐ者"); // the anonymous adventure log
    for (const name of ["ミルドレッド", "ヴォルフガング"]) expect(prompts[0]).not.toContain(name);
    for (const s of eldiaWorld.npcs.flatMap((n) => [...n.secrets, ...n.goals, ...n.fears]).filter((x) => x.length >= 6)) expect(prompts[0]).not.toContain(s);
    expect(ledger.spentToday("ensemble")).toBe(2500);
    expect(ledger.spentToday()).toBe(0);
    const stories = (kernel.consoleSnapshot() as any).ensembles;
    expect(stories).toHaveLength(1);
    expect(stories[0]).toMatchObject({ status: "accepted", title: "渡しの週", week_from: "2026-12-07", week_to: SUNDAY });
    expect(JSON.stringify(kernel.publicSnapshot())).not.toContain("渡しの週");
    expect(kernel.dailyPendingDays()).toEqual([]);
  });

  it("is checked like the newspaper: no names from outside the week, no players, no markup", () => {
    for (const [text, rule] of [
      ["ある週\nエレナが薬草を摘んでいた。", "name_not_in_report"],
      ["ある週\nヴォルフガングが舟を漕いだ。", "player_name"],
      ["ある週\n<b>渡し</b>が変わった。", "markup"],
      [`ある週\n${"長".repeat(2500)}`, "too_long"],
    ]) {
      const { kernel, setNow } = week();
      setNow(new Date("2026-12-13T19:30:00Z"));
      for (const d of ["2026-12-12", SUNDAY]) {
        kernel.dailySnapshot(d);
        kernel.dailyReport(d);
        kernel.dailyAdventures(d);
      }
      const r = kernel.dailyEnsemble(SUNDAY, { text }) as any;
      expect(r.status).toBe("rejected");
      expect(r.violations).toContain(rule);
      expect(r.text).toBeNull();
    }
  });

  it("weekdays are not due, and a quiet week has no story", () => {
    const { kernel, setNow } = week();
    setNow(new Date("2026-12-13T19:30:00Z"));
    expect(kernel.dailyEnsemble("2026-12-12", { text: "題\n本文" })).toMatchObject({ status: "not_due", text: null });
    let now = new Date("2026-12-14T03:00:00Z");
    const quiet = makeKernel({ now: () => now }).kernel;
    expect(quiet.dailyEnsemble(SUNDAY, {})).toMatchObject({ status: "none", reason: "quiet week" });
    void now;
    const src = quiet.ensembleSource(SUNDAY) as any;
    expect(ensemblePrompt(src)).toContain("（なし）");
  });
});
