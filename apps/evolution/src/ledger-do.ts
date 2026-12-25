/** evolution's own Durable Object for the LLM budget ledger (not the game's World DO). */
import { DurableObject } from "cloudflare:workers";
import { BudgetLedger, type LedgerValue } from "./ledger.js";
import type { Env } from "./index.js";

export class EvolutionLedger extends DurableObject<Env> {
  private ledger: BudgetLedger;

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
  }

  reserve(runId: string, step: string, model: string, tokens: number) {
    return this.ledger.reserve(runId, step, model, tokens);
  }

  settle(runId: string, step: string, used: number, status: "settled" | "failed", error?: string) {
    this.ledger.settle(runId, step, used, status, error);
  }

  usage() {
    return this.ledger.usage();
  }
}
