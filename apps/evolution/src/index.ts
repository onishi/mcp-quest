/**
 * evolution Worker (phase 3). Cron-only: no public HTTP surface.
 * See docs/phase3-design.md §2, §8 and §11.
 */
import { type DailyGateApi, type NewsEditor, runDaily } from "./daily.js";
import type { GatewayConfig, LedgerApi } from "./gateway.js";
import { draftNews, type ReportForNews } from "./news.js";

export { EvolutionLedger } from "./ledger-do.js";

export interface Env {
  /** Service binding to the game Worker's DailyGate entrypoint. */
  GAME: DailyGateApi;
  /** evolution's own budget ledger (Durable Object). */
  LEDGER: DurableObjectNamespace;
  /** Worker Secret (evolution only, set by a human; never in git, logs or chat). */
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  /** Tokens per world day for all LLM jobs. "0" (default) keeps the gateway off. */
  LLM_DAILY_TOKEN_BUDGET?: string;
}

export function gatewayConfig(env: Env): GatewayConfig {
  return { apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL, dailyTokenBudget: Number(env.LLM_DAILY_TOKEN_BUDGET ?? "0") || 0 };
}

export function ledgerOf(env: Env): LedgerApi {
  return env.LEDGER.get(env.LEDGER.idFromName("ledger")) as unknown as LedgerApi;
}

export default {
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const editNews: NewsEditor = (day, report, latest) => {
      const worldId = String(report.run_id ?? "").split(":")[0] ?? "world";
      const worldName = typeof report.world_name === "string" ? report.world_name : "この世界";
      return draftNews(gatewayConfig(env), ledgerOf(env), worldId, worldName, report as unknown as ReportForNews, latest);
    };
    ctx.waitUntil(runDaily(env.GAME, console.log, editNews).then((r) => console.log(`daily: ${r.done.length} done, ${r.failed.length} failed`)));
  },
  async fetch(): Promise<Response> {
    return new Response("not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
