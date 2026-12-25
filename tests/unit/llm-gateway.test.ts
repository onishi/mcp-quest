import { describe, expect, it } from "vitest";
import { estimateTokens, generate, type GatewayConfig } from "../../apps/evolution/src/gateway.js";
import { BudgetLedger } from "../../apps/evolution/src/ledger.js";
import { memorySql } from "../helpers/sqlite.js";

const KEY = "test-key-not-real";
const on: GatewayConfig = { apiKey: KEY, model: "gemini-test", dailyTokenBudget: 1000 };

function setup(budget = 1000, now = new Date("2026-12-10T03:00:00Z"), developmentBudget = 0, developmentCallLimit = 10) {
  let t = now;
  const ledger = new BudgetLedger(memorySql(), budget, () => t, 0, 0, 0, developmentBudget, developmentCallLimit);
  ledger.init();
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const reply = (body: unknown, status = 200) =>
    (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
  return { ledger, calls, reply, advance: (d: Date) => (t = d) };
}
const ok = (text: string, total: number) => ({ candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }], usageMetadata: { totalTokenCount: total } });
const req = (step: string, prompt = "今日の世界報告を新聞らしく書き直してください。", maxOutputTokens = 200) => ({ runId: "eldia:2026-12-09:news", step, prompt, maxOutputTokens });

describe("LLM gateway (phase 3, 3-5)", () => {
  it("is off without a key, a model or a budget, and then makes no network call", async () => {
    const { ledger, calls, reply } = setup();
    for (const cfg of [{ ...on, apiKey: undefined }, { ...on, model: "" }, { ...on, dailyTokenBudget: 0 }])
      expect(await generate(cfg, ledger, req("a"), reply(ok("x", 1)))).toEqual({ ok: false, reason: "disabled" });
    expect(calls).toHaveLength(0);
  });

  it("calls Gemini with the key in a header (not the URL), and settles the reported usage", async () => {
    const { ledger, calls, reply } = setup();
    const r = await generate(on, ledger, req("a"), reply(ok("号外", 120)));
    expect(r).toEqual({ ok: true, text: "号外", usedTokens: 120 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent");
    expect(calls[0]!.url).not.toContain(KEY);
    expect((calls[0]!.init.headers as Record<string, string>)["x-goog-api-key"]).toBe(KEY);
    expect(ledger.spentToday()).toBe(120);
  });

  it("never runs the same step twice (retries of a daily run do not spend again)", async () => {
    const { ledger, calls, reply } = setup();
    await generate(on, ledger, req("a"), reply(ok("1", 50)));
    const again = await generate(on, ledger, req("a"), reply(ok("2", 50)));
    expect(again).toMatchObject({ ok: false, reason: "done" });
    expect(calls).toHaveLength(1);
    expect(ledger.spentToday()).toBe(50);
  });

  it("refuses a call that could exceed today's budget, before any network call", async () => {
    const { ledger, calls, reply } = setup(300);
    const big = req("big", "x".repeat(200), 200); // estimate 400 > 300
    expect(estimateTokens(big.prompt, big.maxOutputTokens)).toBe(400);
    expect(await generate({ ...on, dailyTokenBudget: 300 }, ledger, big, reply(ok("x", 1)))).toMatchObject({ ok: false, reason: "budget" });
    expect(calls).toHaveLength(0);
    const small = await generate({ ...on, dailyTokenBudget: 300 }, ledger, req("s", "短い", 100), reply(ok("y", 250)));
    expect(small.ok).toBe(true);
    // 250 spent: a second call estimated at 102 does not fit in the remaining 50.
    expect(await generate({ ...on, dailyTokenBudget: 300 }, ledger, req("t", "短い", 100), reply(ok("z", 1)))).toMatchObject({ ok: false, reason: "budget" });
  });

  it("development requires its own budget and accounts for reservations and actual usage separately", async () => {
    const runId = "eldia:2026-12-10:development";
    const development = { ...req("first", "test", 100), runId };
    const disabled = setup();
    expect(await generate(on, disabled.ledger, development, disabled.reply(ok("x", 1))))
      .toMatchObject({ ok: false, reason: "budget" });
    expect(disabled.calls).toHaveLength(0);

    const { ledger, calls, reply } = setup(1000, undefined, 150);
    expect(ledger.reserve(runId, "pending", on.model!, 100)).toEqual({ ok: true });
    expect(await generate(on, ledger, development, reply(ok("x", 1))))
      .toMatchObject({ ok: false, reason: "budget" });
    expect(calls).toHaveLength(0);

    ledger.settle(runId, "pending", 20, "settled");
    expect(await generate(on, ledger, development, reply(ok("x", 42)))).toMatchObject({ ok: true });
    expect(await generate(on, ledger, development, reply(ok("x", 42)))).toMatchObject({ ok: false, reason: "done" });
    expect(await generate(on, ledger, req("news"), reply(ok("news", 75)))).toMatchObject({ ok: true });
    expect(calls).toHaveLength(2);
    expect(ledger.spentToday("development")).toBe(62);
    expect(ledger.spentToday()).toBe(75);
  });

  it("limits development calls before fetch, including failures and pending work", async () => {
    const runId = "eldia:2026-12-10:development";
    const request = { ...req("work"), runId };
    const disabled = setup(1000, undefined, 1000, 0);
    expect(await generate(on, disabled.ledger, request, disabled.reply(ok("x", 1))))
      .toEqual({ ok: false, reason: "call_limit" });
    expect(disabled.calls).toHaveLength(0);

    const { ledger, calls, reply, advance } = setup(1000, undefined, 1000, 2);
    expect(ledger.reserve(runId, "pending", on.model!, 100)).toEqual({ ok: true });
    expect(await generate(on, ledger, request, reply({}, 400))).toMatchObject({ ok: false, reason: "error" });
    expect(await generate(on, ledger, request, reply(ok("x", 1)))).toMatchObject({ ok: false, reason: "done" });
    expect(await generate(on, ledger, { ...request, step: "another" }, reply(ok("x", 1))))
      .toEqual({ ok: false, reason: "call_limit" });
    expect(calls).toHaveLength(1);
    expect(await generate(on, ledger, req("news"), reply(ok("news", 5)))).toMatchObject({ ok: true });

    advance(new Date("2026-12-10T19:00:00Z"));
    expect(await generate(on, ledger, { ...request, runId: "eldia:2026-12-11:development" }, reply(ok("x", 1))))
      .toMatchObject({ ok: true });
  });

  it("the budget resets at the 04:00 JST world-day boundary", async () => {
    const { ledger, reply, advance } = setup(300);
    await generate({ ...on, dailyTokenBudget: 300 }, ledger, req("a", "短い", 100), reply(ok("y", 290)));
    expect(ledger.spentToday()).toBe(290);
    advance(new Date("2026-12-10T19:00:00Z")); // 04:00 JST next day
    expect(ledger.spentToday()).toBe(0);
  });

  it("records failures without the prompt or the key, counting what may have been billed", async () => {
    const { ledger, reply } = setup();
    const rejected = await generate(on, ledger, req("bad"), reply({ error: { message: `bad key ${KEY}` } }, 400));
    expect(rejected).toEqual({ ok: false, reason: "error", detail: "http 400" });
    const server = await generate(on, ledger, req("down"), reply({}, 503));
    expect(server).toMatchObject({ ok: false, detail: "http 503" });
    const empty = await generate(on, ledger, req("empty"), reply({ candidates: [{ finishReason: "SAFETY" }], usageMetadata: { totalTokenCount: 30 } }));
    expect(empty).toMatchObject({ ok: false, detail: "empty response" });
    const rows = JSON.stringify(ledger.usage());
    expect(rows).not.toContain(KEY);
    const all = JSON.stringify((ledger as any).sql.all("SELECT * FROM llm_usage"));
    expect(all).not.toContain(KEY);
    expect(all).not.toContain("新聞らしく");
    // 400 → 0, 503 → the reservation, empty → reported usage
    expect(ledger.spentToday()).toBe(estimateTokens(req("x").prompt, 200) + 30);
  });

  it("a network error or timeout settles the reservation as failed", async () => {
    const { ledger } = setup();
    const boom = (async () => {
      throw Object.assign(new Error("t"), { name: "TimeoutError" });
    }) as unknown as typeof fetch;
    expect(await generate(on, ledger, req("slow"), boom)).toEqual({ ok: false, reason: "error", detail: "timeout" });
    expect((ledger as any).sql.all("SELECT status FROM llm_usage")).toEqual([{ status: "failed" }]);
  });
});
