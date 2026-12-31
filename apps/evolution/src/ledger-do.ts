/** evolution's own Durable Object for the LLM budget ledger (not the game's World DO). */
import { DurableObject } from "cloudflare:workers";
import { BudgetLedger, type LedgerValue, poolOf, worldDay } from "./ledger.js";
import { DevelopmentBudget, developmentLimits, type TokenSplit } from "./development-budget.js";
import { DevelopmentRuns, type DevelopmentOutcome } from "./development-runs.js";
import type { RevisionTask } from "./development-job.js";
import type { Env } from "./index.js";

export class EvolutionLedger extends DurableObject<Env> {
  private ledger: BudgetLedger;
  private development: DevelopmentBudget;
  private runs: DevelopmentRuns;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const sql = {
      all<T>(q: string, ...p: LedgerValue[]) {
        return ctx.storage.sql.exec(q, ...p).toArray() as T[];
      },
      run(q: string, ...p: LedgerValue[]) {
        ctx.storage.sql.exec(q, ...p).toArray();
      },
    };
    this.ledger = new BudgetLedger(sql, Number(env.LLM_DAILY_TOKEN_BUDGET ?? "0") || 0, undefined, Number(env.LLM_SCENARIO_TOKEN_BUDGET ?? "0") || 0,
      Number(env.LLM_ENSEMBLE_TOKEN_BUDGET ?? "0") || 0,
      Number(env.LLM_TRIAGE_TOKEN_BUDGET ?? "0") || 0,
      Number(env.LLM_DEVELOPMENT_TOKEN_BUDGET ?? "0") || 0,
      Number(env.LLM_DEVELOPMENT_CALL_LIMIT ?? "0"),
    );
    this.ledger.init();
    this.development = new DevelopmentBudget(sql, developmentLimits(env));
    this.development.init();
    this.runs = new DevelopmentRuns(sql);
    this.runs.init();
  }

  reserve(runId: string, step: string, model: string, tokens: number) {
    if (poolOf(runId) === "development") return { ok: false, reason: "time_limit" } as const;
    return this.ledger.reserve(runId, step, model, tokens);
  }

  settle(runId: string, step: string, used: number, status: "settled" | "failed", error?: string) {
    this.ledger.settle(runId, step, used, status, error);
  }

  beginDevelopment(lease: string, maximum?: number, expectedDay?: string) {
    return this.development.begin(lease, maximum, expectedDay);
  }

  endDevelopment(lease: string) {
    this.development.end(lease);
  }

  reserveDevelopment(lease: string, runId: string, step: string, model: string, split: TokenSplit) {
    return this.ctx.storage.transactionSync(() => {
      const day = worldDay(new Date());
      if (poolOf(runId) !== "development" || !runId.endsWith(`:${day}:development`)) {
        return { ok: false, reason: "time_limit" } as const;
      }
      if (this.development.hasAttempt(step)) return { ok: false, reason: "done", status: "recorded", used: 0 } as const;
      const blocked = this.development.canReserve(lease, day, split);
      if (blocked) return { ok: false, reason: blocked } as const;
      const result = this.ledger.reserve(runId, step, model, split.input + split.output);
      if (result.ok) this.development.reserve(step, day, split);
      return result;
    });
  }

  settleDevelopment(runId: string, step: string, split: TokenSplit, status: "settled" | "failed", error?: string) {
    this.ctx.storage.transactionSync(() => {
      this.ledger.settle(runId, step, split.input + split.output, status, error);
      this.development.settle(step, split);
    });
  }

  /** Claim today's development run (7-3). Only a "start" claim may run the job. */
  claimDevelopment(worldId: string, approved: RevisionTask[]) {
    return this.ctx.storage.transactionSync(() => this.runs.claim(worldId, approved));
  }

  finishDevelopment(runId: string, outcome: DevelopmentOutcome) {
    this.runs.finish(runId, outcome);
  }

  /** Recent development runs for the operator, newest first. */
  developmentRuns(limit?: number) {
    return this.runs.list(limit);
  }

  developmentUsage(day: string) {
    return { ...this.development.usage(day), ...this.ledger.developmentUsage(day) };
  }

  usage() {
    return this.ledger.usage();
  }
}
