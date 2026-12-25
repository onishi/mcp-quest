/**
 * LLM budget ledger (phase 3, 3-5; spec §11.3). Every LLM call is reserved
 * before it is made and settled after, per world day (JST 04:00 boundary).
 * One row per (runId, step): a step that already ran is never called again,
 * so retries of a daily run do not spend twice. Lives in evolution's own
 * Durable Object (EvolutionLedger), never in the game's World DO.
 */
export type LedgerValue = string | number | null;
export interface LedgerSql {
  all<T>(query: string, ...params: LedgerValue[]): T[];
  run(query: string, ...params: LedgerValue[]): void;
}

export type ReserveResult =
  | { ok: true }
  | { ok: false; reason: "budget"; remaining: number }
  | { ok: false; reason: "call_limit" | "cost_limit" | "time_limit" }
  | { ok: false; reason: "done"; status: string; used: number };

/** World day: the date in JST shifted by the 04:00 boundary (same rule as the game). */
export function worldDay(now: Date): string {
  return new Date(now.getTime() + (9 - 4) * 3600_000).toISOString().slice(0, 10);
}

/** The last segment of runId selects a separate budget for known job types. */
export type Pool = "scenario" | "ensemble" | "triage" | "development" | "default";

export function poolOf(runId: string): Pool {
  const job = runId.slice(runId.lastIndexOf(":") + 1);
  if (!runId.includes(":")) return "default";
  switch (job) {
    case "scenario":
    case "ensemble":
    case "triage":
    case "development":
      return job;
    default:
      return "default";
  }
}

export class BudgetLedger {
  constructor(
    private readonly sql: LedgerSql,
    private readonly dailyTokenBudget: number,
    private readonly now: () => Date = () => new Date(),
    private readonly scenarioTokenBudget = 0,
    private readonly ensembleTokenBudget = 0,
    private readonly triageTokenBudget = 0,
    private readonly developmentTokenBudget = 0,
    private readonly developmentCallLimit = 0,
  ) {}

  init(): void {
    this.sql.run(`CREATE TABLE IF NOT EXISTS llm_usage (
      id TEXT PRIMARY KEY, world_day TEXT NOT NULL, run_id TEXT NOT NULL, step TEXT NOT NULL, model TEXT NOT NULL,
      reserved INTEGER NOT NULL, used INTEGER, status TEXT NOT NULL, error TEXT, created_at TEXT NOT NULL, settled_at TEXT
    )`);
    this.sql.run("CREATE INDEX IF NOT EXISTS llm_usage_by_day ON llm_usage (world_day)");
  }

  private todayRows(pool: Pool) {
    const rows = this.sql.all<{ run_id: string; n: number | null }>(
      "SELECT run_id, CASE WHEN status = 'reserved' THEN reserved ELSE COALESCE(used, reserved) END AS n FROM llm_usage WHERE world_day = ?",
      worldDay(this.now()),
    );
    return rows.filter((row) => poolOf(row.run_id) === pool);
  }

  /** Tokens counted against today's budget of a pool: used for settled calls, reserved for calls in flight. */
  spentToday(pool: Pool = "default"): number {
    return this.todayRows(pool).reduce((total, row) => total + (row.n ?? 0), 0);
  }

  reserve(runId: string, step: string, model: string, tokens: number): ReserveResult {
    const id = `${runId}:${step}`;
    const prev = this.sql.all<{ status: string; used: number | null; reserved: number }>("SELECT status, used, reserved FROM llm_usage WHERE id = ?", id)[0];
    if (prev) return { ok: false, reason: "done", status: prev.status, used: prev.used ?? prev.reserved };
    const pool = poolOf(runId);
    const budget = {
      default: this.dailyTokenBudget,
      scenario: this.scenarioTokenBudget,
      ensemble: this.ensembleTokenBudget,
      triage: this.triageTokenBudget,
      development: this.developmentTokenBudget,
    }[pool];
    const rows = this.todayRows(pool);
    const remaining = budget - rows.reduce((total, row) => total + (row.n ?? 0), 0);
    if (tokens <= 0 || tokens > remaining) return { ok: false, reason: "budget", remaining: Math.max(0, remaining) };
    if (pool === "development" && (!Number.isSafeInteger(this.developmentCallLimit) || rows.length >= this.developmentCallLimit)) {
      return { ok: false, reason: "call_limit" };
    }
    this.sql.run(
      "INSERT INTO llm_usage (id, world_day, run_id, step, model, reserved, used, status, error, created_at, settled_at) VALUES (?, ?, ?, ?, ?, ?, NULL, 'reserved', NULL, ?, NULL)",
      id,
      worldDay(this.now()),
      runId,
      step,
      model,
      tokens,
      this.now().toISOString(),
    );
    return { ok: true };
  }

  settle(runId: string, step: string, used: number, status: "settled" | "failed", error?: string): void {
    this.sql.run(
      "UPDATE llm_usage SET used = ?, status = ?, error = ?, settled_at = ? WHERE id = ? AND status = 'reserved'",
      Math.max(0, Math.round(used)),
      status,
      error ? error.slice(0, 200) : null,
      this.now().toISOString(),
      `${runId}:${step}`,
    );
  }

  developmentUsage(day: string) {
    const rows = this.sql.all<{ run_id: string; tokens: number }>(
      "SELECT run_id, COALESCE(used, reserved) AS tokens FROM llm_usage WHERE world_day = ?", day,
    ).filter((row) => poolOf(row.run_id) === "development");
    return { calls: rows.length, tokens: rows.reduce((sum, row) => sum + row.tokens, 0) };
  }

  usage(days = 7) {
    return this.sql.all<{ world_day: string; calls: number; used: number }>(
      "SELECT world_day, COUNT(*) AS calls, SUM(COALESCE(used, reserved)) AS used FROM llm_usage GROUP BY world_day ORDER BY world_day DESC LIMIT ?",
      days,
    );
  }
}
