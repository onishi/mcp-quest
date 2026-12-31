import { type LedgerSql, worldDay } from "./ledger.js";

export interface DevelopmentEnv {
  LLM_DEVELOPMENT_TOKEN_BUDGET?: string;
  LLM_DEVELOPMENT_CALL_LIMIT?: string;
  LLM_DEVELOPMENT_COST_NANODOLLARS?: string;
  LLM_DEVELOPMENT_INPUT_NANODOLLARS_PER_TOKEN?: string;
  LLM_DEVELOPMENT_OUTPUT_NANODOLLARS_PER_TOKEN?: string;
  LLM_DEVELOPMENT_TIME_MS?: string;
}

export interface TokenSplit { input: number; output: number }

export function developmentLimits(env: DevelopmentEnv) {
  const value = (raw?: string) => {
    const n = Number(raw);
    return Number.isSafeInteger(n) && n > 0 ? n : 0;
  };
  return {
    tokens: value(env.LLM_DEVELOPMENT_TOKEN_BUDGET),
    calls: Math.min(2, value(env.LLM_DEVELOPMENT_CALL_LIMIT)),
    cost: value(env.LLM_DEVELOPMENT_COST_NANODOLLARS),
    input: value(env.LLM_DEVELOPMENT_INPUT_NANODOLLARS_PER_TOKEN),
    output: value(env.LLM_DEVELOPMENT_OUTPUT_NANODOLLARS_PER_TOKEN),
    time: Math.min(600_000, value(env.LLM_DEVELOPMENT_TIME_MS)),
  };
}

/** Synchronous operations. EvolutionLedger combines call writes with BudgetLedger in one transaction. */
export class DevelopmentBudget {
  constructor(
    private readonly sql: LedgerSql,
    private readonly limits: ReturnType<typeof developmentLimits>,
    private readonly now = Date.now,
  ) {}

  init() {
    this.sql.run(`CREATE TABLE IF NOT EXISTS development_time (
      id TEXT PRIMARY KEY, day TEXT NOT NULL, started INTEGER NOT NULL,
      reserved INTEGER NOT NULL, used INTEGER
    )`);
    this.sql.run(`CREATE TABLE IF NOT EXISTS development_cost (
      id TEXT PRIMARY KEY, day TEXT NOT NULL, reserved INTEGER NOT NULL, used INTEGER,
      input_tokens INTEGER, output_tokens INTEGER
    )`);
  }

  private total(table: "development_time" | "development_cost", day: string) {
    return this.sql.all<{ total: number }>(
      `SELECT COALESCE(SUM(COALESCE(used, reserved)), 0) AS total FROM ${table} WHERE day = ?`, day,
    )[0]!.total;
  }

  /** Reserve time for one run. With `expectedDay`, nothing is reserved once that world day is over. */
  begin(id: string, maximum = this.limits.time, expectedDay?: string) {
    if (!Number.isSafeInteger(maximum) || maximum <= 0) return null;
    const start = this.now();
    const day = worldDay(new Date(start));
    if (expectedDay !== undefined && day !== expectedDay) return null;
    const boundary = Date.parse(day + "T19:00:00Z");
    const remaining = Math.min(maximum, this.limits.time - this.total("development_time", day), boundary - start);
    if (!Object.values(this.limits).every(Boolean) || remaining <= 0) return null;
    this.sql.run("INSERT INTO development_time VALUES (?, ?, ?, ?, NULL)", id, day, start, remaining);
    return { day, start, deadline: start + remaining };
  }

  end(id: string) {
    this.sql.run(
      "UPDATE development_time SET used = MIN(reserved, MAX(0, ? - started)) WHERE id = ? AND used IS NULL",
      this.now(), id,
    );
  }

  private price(split: TokenSplit) {
    return split.input * this.limits.input + split.output * this.limits.output;
  }

  hasAttempt(step: string) {
    return this.sql.all("SELECT 1 FROM development_cost WHERE id = ?", step).length > 0;
  }

  canReserve(id: string, day: string, split: TokenSplit) {
    const running = this.sql.all<{ started: number; reserved: number }>(
      "SELECT started, reserved FROM development_time WHERE id = ? AND day = ? AND used IS NULL", id, day,
    )[0];
    if (!running || running.started + running.reserved <= this.now() || !Object.values(this.limits).every(Boolean)) {
      return "time_limit" as const;
    }
    const price = this.price(split);
    if (!Number.isSafeInteger(price) || price > this.limits.cost - this.total("development_cost", day)) {
      return "cost_limit" as const;
    }
    return null;
  }

  reserve(id: string, day: string, split: TokenSplit) {
    this.sql.run("INSERT INTO development_cost VALUES (?, ?, ?, NULL, NULL, NULL)", id, day, this.price(split));
  }

  settle(id: string, split: TokenSplit) {
    this.sql.run("UPDATE development_cost SET used = ?, input_tokens = ?, output_tokens = ? WHERE id = ? AND used IS NULL",
      this.price(split), split.input, split.output, id);
  }

  usage(day: string) {
    return { nanos: this.total("development_cost", day), elapsedMs: this.total("development_time", day) };
  }
}
