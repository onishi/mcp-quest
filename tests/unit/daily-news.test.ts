import { describe, expect, it } from "vitest";
import { eldiaWorld } from "@mcp-quest/world";
import { runDaily, type DailyGateApi } from "../../apps/evolution/src/daily.js";
import { BudgetLedger } from "../../apps/evolution/src/ledger.js";
import { draftNews, newsPrompt } from "../../apps/evolution/src/news.js";
import { newsHeadline } from "../../packages/kernel/src/kernel.js";
import { makeKernel, newPlayer, rid } from "../helpers/world.js";
import { memorySql } from "../helpers/sqlite.js";

const DRIVEN = eldiaWorld.facts.find((f) => f.id === "fact_highway_bandits_driven")!.text;
const BEFORE = eldiaWorld.facts.find((f) => f.id === "fact_highway_bandits")!.text;

/** A finished day 2026-12-10 with one public canon (bandits driven off, replacing the bandits) and a player. */
function world() {
  let now = new Date("2026-12-10T03:00:00Z");
  const { kernel } = makeKernel({ now: () => now });
  const acc = newPlayer(kernel, "ひみつの表示名");
  kernel.call(acc, "create_character", { name: "ゼファリオン", race: "human", class: "warrior", request_id: rid() });
  const ts = now.toISOString();
  kernel.sql.run("INSERT OR REPLACE INTO facts (id, text, status, visibility, source_event_ids, established_at) VALUES ('fact_highway_bandits_driven', ?, 'established', 'public', '[]', ?)", DRIVEN, ts);
  kernel.sql.run("INSERT OR REPLACE INTO facts (id, text, status, visibility, source_event_ids, established_at, superseded_by) VALUES ('fact_highway_bandits', ?, 'superseded', 'public', '[]', ?, 'fact_highway_bandits_driven')", BEFORE, ts);
  now = new Date("2026-12-11T03:00:00Z");
  return { kernel, setNow: (d: Date) => (now = d) };
}

function gateFor(kernel: any): DailyGateApi {
  const wrap = async <T>(fn: () => T) => {
    try {
      return { ok: true, result: fn() as any };
    } catch (e: any) {
      return { ok: false, error: { code: e.code ?? "X", message: e.message } };
    }
  };
  return {
    pendingDays: () => wrap(() => kernel.dailyPendingDays()),
    snapshot: (d) => wrap(() => kernel.dailySnapshot(d)),
    report: (d) => wrap(() => kernel.dailyReport(d)),
    news: (d, draft) => wrap(() => kernel.dailyNews(d, draft)),
    adventures: (d) => wrap(() => kernel.dailyAdventures(d)),
    inventory: (d) => wrap(() => kernel.dailyInventory(d)),
    consequence: (d) => wrap(() => kernel.dailyConsequence(d)),
    scenarioBrief: (d) => wrap(() => kernel.scenarioBrief(d)),
    ensembleSource: (d) => wrap(() => kernel.ensembleSource(d)),
    ensemble: (d, draft) => wrap(() => kernel.dailyEnsemble(d, draft)),
    triageSource: (d) => wrap(() => kernel.triageSource(d)),
    triage: (d, draft) => wrap(() => kernel.dailyTriage(d, draft)),
    scenarioDraft: async (d, draft) => {
      try {
        return { ok: true, result: (await kernel.dailyScenarioDraft(d, draft)) as any };
      } catch (e: any) {
        return { ok: false, error: { code: e.code ?? "X", message: e.message } };
      }
    },
  };
}

const GOOD = "街道に静けさ戻る\n行商人を脅していた盗賊の一味が、ついに追い払われた。ある冒険者の働きだという。";

describe("daily newspaper (phase 3, 3-6)", () => {
  it("keeps a draft that only retells the report", () => {
    const { kernel } = world();
    kernel.dailySnapshot("2026-12-10");
    kernel.dailyReport("2026-12-10");
    const n = kernel.dailyNews("2026-12-10", { text: GOOD, model: "gemini-3.8-flash", used_tokens: 321 }) as any;
    expect(n).toMatchObject({ source: "llm", text: GOOD, model: "gemini-3.8-flash", used_tokens: 321, reason: null, replayed: false });
    // idempotent: a later draft does not replace the first newspaper
    expect(kernel.dailyNews("2026-12-10", { text: "別の記事" })).toMatchObject({ replayed: true, text: GOOD });
  });

  it("falls back to the fixed form when the draft brings in secrets, other people, players or markup", () => {
    const secret = eldiaWorld.facts.find((f) => f.visibility === "secret" && f.text.length >= 6)!.text;
    const cases: Array<[string, string]> = [
      [`${GOOD}\n${secret}`, "secret"],
      [`${GOOD}\n薬師エレナも喜んでいる。`, "name_not_in_report"],
      [`${GOOD}\nゼファリオンの活躍だ。`, "player_name"],
      [`${GOOD}\nひみつの表示名さんに感謝。`, "player_name"],
      [`${GOOD}\n詳しくは https://example.com`, "markup"],
      ["あ".repeat(1300), "too_long"],
    ];
    for (const [text, rule] of cases) {
      const { kernel } = world();
      kernel.dailySnapshot("2026-12-10");
      kernel.dailyReport("2026-12-10");
      const n = kernel.dailyNews("2026-12-10", { text, model: "m", used_tokens: 10 }) as any;
      expect(n.source, rule).toBe("fixed");
      expect(n.reason, rule).toContain(rule);
      expect(n.text).toBe(`エルディアだより\n・${DRIVEN}（以前は「${BEFORE}」）`);
      expect(n.used_tokens).toBe(10); // the spend is still recorded
    }
  });

  it("without a draft stores the fixed form with the reason; a quiet day is just quiet", () => {
    const { kernel, setNow } = world();
    kernel.dailySnapshot("2026-12-10");
    kernel.dailyReport("2026-12-10");
    expect(kernel.dailyNews("2026-12-10", { reason: "llm budget (remaining 0)" })).toMatchObject({ source: "fixed", reason: "llm budget (remaining 0)" });
    expect(() => kernel.dailyNews("2026-12-09")).toThrow(); // no report yet
    setNow(new Date("2026-12-12T03:00:00Z"));
    kernel.dailySnapshot("2026-12-11");
    kernel.dailyReport("2026-12-11");
    expect(kernel.dailyNews("2026-12-11")).toMatchObject({ source: "fixed", text: "静かな一日だった。" });
  });

  it("the prompt holds only the report's fact texts", () => {
    const p = newsPrompt("エルディア", { world_day: "2026-12-10", quiet: false, items: [{ text: DRIVEN, replaced: [BEFORE] }] });
    expect(p).toContain(DRIVEN);
    expect(p).toContain("新しい出来事、人物、地名");
    for (const n of eldiaWorld.npcs) for (const x of n.secrets) expect(p).not.toContain(x);
  });

  it("runs end to end: the LLM edits only the newest day, catch-up and quiet days spend nothing", async () => {
    const { kernel, setNow } = world();
    setNow(new Date("2026-12-12T20:00:00Z")); // world day 2026-12-13: 12-10 (canon), 12-11, 12-12 (quiet) pending
    const ledger = new BudgetLedger(memorySql(), 10_000, () => new Date("2026-12-12T20:00:00Z"));
    ledger.init();
    const calls: string[] = [];
    const fake = (async (_u: string, init: RequestInit) => {
      calls.push(String(init.body));
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: GOOD }] } }], usageMetadata: { totalTokenCount: 400 } }), { status: 200 });
    }) as unknown as typeof fetch;
    const cfg = { apiKey: "k", model: "gemini-3.8-flash", dailyTokenBudget: 10_000 };
    // make the newest day the one with canon, so the LLM has something to edit
    kernel.sql.run("UPDATE facts SET established_at = '2026-12-12T03:00:00.000Z' WHERE id IN ('fact_highway_bandits_driven', 'fact_highway_bandits')");
    const r = await runDaily(gateFor(kernel), () => {}, (day, report, latest) => draftNews(cfg, ledger, "eldia", "エルディア", report as any, latest, fake));
    expect(r.failed).toEqual([]);
    expect(r.done.map((d) => [d.day, d.news])).toEqual([["2026-12-10", "fixed"], ["2026-12-11", "fixed"], ["2026-12-12", "llm"]]);
    expect(calls).toHaveLength(1);
    expect(ledger.spentToday()).toBe(400);
    const stored = JSON.parse(kernel.sql.all<any>("SELECT result FROM daily_runs WHERE job = 'news' AND world_day = '2026-12-12'")[0].result);
    expect(stored).toMatchObject({ source: "llm", text: GOOD });
    // rerun: nothing pending, no second call
    await runDaily(gateFor(kernel), () => {}, (day, report, latest) => draftNews(cfg, ledger, "eldia", "エルディア", report as any, latest, fake));
    expect(calls).toHaveLength(1);
  });

  it("an LLM failure never blocks the day", async () => {
    const { kernel } = world();
    const r = await runDaily(gateFor(kernel), () => {}, async () => {
      throw new Error("boom");
    });
    expect(r.failed).toEqual([]);
    expect(r.done.map((d) => d.news)).toEqual(["fixed"]);
    expect(kernel.dailyPendingDays()).toEqual([]);
  });

  it("the public page shows one line per day: the accepted headline, else the first fact and the count", () => {
    const { kernel, setNow } = world();
    kernel.dailySnapshot("2026-12-10");
    kernel.dailyReport("2026-12-10");
    // before the news job: fixed line from the report (one fact)
    expect(kernel.publicSnapshot().events).toEqual([DRIVEN]);
    kernel.dailyNews("2026-12-10", { text: GOOD, model: "m", used_tokens: 1 });
    expect(kernel.publicSnapshot().events).toEqual(["街道に静けさ戻る"]);
    // a day with two facts and a rejected draft: first fact plus the count
    const bell = eldiaWorld.facts.find((f) => f.id === "fact_chapel_bell_rings")!;
    const owls = eldiaWorld.facts.find((f) => f.id === "fact_alan_bran_reconciled")!;
    for (const f of [bell, owls])
      kernel.sql.run("INSERT OR REPLACE INTO facts (id, text, status, visibility, source_event_ids, established_at) VALUES (?, ?, 'established', 'public', '[]', '2026-12-11T05:00:00.000Z')", f.id, f.text);
    setNow(new Date("2026-12-12T03:00:00Z"));
    kernel.dailySnapshot("2026-12-11");
    kernel.dailyReport("2026-12-11");
    kernel.dailyNews("2026-12-11", { text: `${GOOD}\nゼファリオンの活躍だ。` });
    const ev = kernel.publicSnapshot().events as string[];
    expect(ev).toHaveLength(2);
    expect(ev[0]).toMatch(/（ほか1件）$/);
    expect(ev[1]).toBe("街道に静けさ戻る");
  });
});

describe("newsHeadline", () => {
  it("takes a plain first line of reasonable length", () => {
    expect(newsHeadline("【鐘、十年ぶりに鳴る】\n本文")).toBe("鐘、十年ぶりに鳴る");
    expect(newsHeadline("\n# 街道に静けさ戻る\n本文")).toBe("街道に静けさ戻る");
    expect(newsHeadline("あ".repeat(41))).toBeNull();
    expect(newsHeadline("短")).toBeNull();
  });
});
