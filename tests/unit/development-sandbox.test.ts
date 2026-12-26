import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { DevelopmentBudget, developmentLimits } from "../../apps/evolution/src/development-budget.js";
import { reviseScenario, type DevelopmentCheckpoint, type Validation } from "../../apps/evolution/src/development-job.js";
import { generate } from "../../apps/evolution/src/gateway.js";
import type { LedgerValue } from "../../apps/evolution/src/ledger.js";

const env = {
  LLM_DEVELOPMENT_TOKEN_BUDGET: "160000",
  LLM_DEVELOPMENT_CALL_LIMIT: "2",
  LLM_DEVELOPMENT_COST_NANODOLLARS: "1000000000",
  LLM_DEVELOPMENT_INPUT_NANODOLLARS_PER_TOKEN: "1500",
  LLM_DEVELOPMENT_OUTPUT_NANODOLLARS_PER_TOKEN: "7500",
  LLM_DEVELOPMENT_TIME_MS: "600000",
};

describe("development time and cost reservations", () => {
  it("shares one world's time budget across attempts and resets at 04:00 JST", () => {
    using db = new DatabaseSync(":memory:");
    let now = Date.parse("2026-12-26T12:00:00Z");
    const budget = new DevelopmentBudget({
      all: <T>(query: string, ...params: LedgerValue[]) => db.prepare(query).all(...params) as T[],
      run: (query, ...params) => { db.prepare(query).run(...params); },
    }, developmentLimits(env), () => now);
    budget.init();
    expect(budget.begin("first")).toEqual({ day: "2026-12-26", start: now, deadline: now + 600_000 });
    expect(budget.begin("parallel")).toBeNull();
    expect(budget.canReserve("first", "2026-12-26", { input: 100_000, output: 130_000 })).toBe("cost_limit");
    const split = { input: 10_000, output: 40_000 };
    expect(budget.canReserve("first", "2026-12-26", split)).toBeNull();
    budget.reserve("task:first", "2026-12-26", split);
    expect(budget.usage("2026-12-26")).toEqual({ nanos: 315_000_000, elapsedMs: 600_000 });
    budget.settle("task:first", { input: 1000, output: 3000 });
    budget.settle("task:first", { input: 0, output: 0 });
    now += 100_000;
    budget.end("first");
    expect(budget.usage("2026-12-26")).toEqual({ nanos: 24_000_000, elapsedMs: 100_000 });
    expect(budget.begin("second")?.deadline).toBe(now + 500_000);
    now = Date.parse("2026-12-26T19:00:00Z");
    expect(budget.begin("invalid", -1)).toBeNull();
    expect(budget.begin("smoke", 1000)?.deadline).toBe(now + 1000);
    expect(budget.begin("tomorrow")?.deadline).toBe(now + 599_000);
    expect(budget.hasAttempt("task:first")).toBe(true);
  });
});

it("allows a longer wait only for development and charges thought tokens as output", async () => {
  const seen = vi.spyOn(AbortSignal, "timeout");
  try {
    const ledger = { reserve: vi.fn(() => ({ ok: true as const })), settle: vi.fn() };
    const fetchFixture = async () => Response.json({
      candidates: [{ content: { parts: [{ text: "{}" }] } }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20, thoughtsTokenCount: 30, totalTokenCount: 60 },
    });
    const cfg = { apiKey: "fixture", model: "fixture", dailyTokenBudget: 200_000 };
    const request = { runId: "test", step: "draft", prompt: "test", maxOutputTokens: 100 };
    await generate(cfg, ledger, request, fetchFixture);
    expect(seen).toHaveBeenLastCalledWith(60_000);
    await generate(cfg, ledger, { ...request, developmentDeadline: Date.now() + 590_000 }, fetchFixture);
    expect(seen).toHaveBeenLastCalledWith(540_000);
    expect(ledger.reserve).toHaveBeenLastCalledWith("test", "draft", "fixture", 360, { input: 260, output: 100 });
    expect(ledger.settle).toHaveBeenLastCalledWith("test", "draft", 60, "settled", undefined, { input: 10, output: 50 });
  } finally {
    seen.mockRestore();
  }
});

it("resumes a saved response after a Sandbox failure without making another model request", async () => {
  const state: DevelopmentCheckpoint = {
    task: { taskId: "fixture", baseCommit: "a".repeat(40), path: "world/scenarios/test.json", handoff: "" },
    attempts: [], reason: "pending", next: "resume",
  };
  const transport = vi.fn(async () => Response.json({
    candidates: [{ content: { parts: [{ text: "{}" }] } }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20, totalTokenCount: 30 },
  }));
  const options = {
    task: state.task, state, transport, runId: "local:2026-12-26:development", tokens: 160_000,
    deadline: Date.now() + 10_000,
    source: async () => "{}",
    validate: vi.fn<() => Promise<Validation>>().mockRejectedValueOnce(new Error("container stopped"))
      .mockResolvedValue({ ok: true, report: { candidate: "fixture", checks: ["scope"] }, bundle: "fixture" }),
    save: vi.fn(async () => {}),
    ledger: { reserve: async () => ({ ok: true as const }), settle: async () => {} },
  };
  await expect(reviseScenario(options)).rejects.toThrow("container stopped");
  expect(options.save).toHaveBeenCalledOnce();
  await reviseScenario(options);
  expect(state.validation?.ok).toBe(true);
  expect(transport).toHaveBeenCalledOnce();
});

it("rejects a development request with neither fixtures nor a live gateway", async () => {
  const state: DevelopmentCheckpoint = {
    task: { taskId: "fixture", baseCommit: "a".repeat(40), path: "world/scenarios/escort_herbs.json", handoff: "" },
    attempts: [], reason: "pending", next: "resume",
  };
  const source = vi.fn(async () => "{}");
  await expect(reviseScenario({
    task: state.task, state, source, runId: "fixture", tokens: 160_000, deadline: Date.now() + 10_000,
    validate: vi.fn(), save: vi.fn(),
    ledger: { reserve: vi.fn(), settle: vi.fn() },
  })).rejects.toThrow("disabled");
  expect(source).not.toHaveBeenCalled();
});
