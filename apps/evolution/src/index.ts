/**
 * evolution Worker (phase 3). Cron-only: no public HTTP surface.
 * See docs/phase3-design.md §2, §8 and §11.
 */
import { type DailyGateApi, type NewsEditor, type ScenarioEditor, type EnsembleWriter, type TriageEditor, runDaily } from "./daily.js";
import type { GatewayConfig, LedgerApi } from "./gateway.js";
import { draftNews, type ReportForNews } from "./news.js";
import { draftScenario, type ScenarioBrief } from "./scenario.js";
import { draftEnsemble, type EnsembleSource } from "./ensemble.js";
import { draftTriage, type TriageSource } from "./triage.js";

import type { DevelopmentEnv } from "./development-budget.js";

export { EvolutionLedger } from "./ledger-do.js";

export interface Env extends DevelopmentEnv {
  /** Service binding to the game Worker's DailyGate entrypoint. */
  GAME: DailyGateApi;
  /** evolution's own budget ledger (Durable Object). */
  LEDGER: DurableObjectNamespace;
  /** Worker Secret (evolution only, set by a human; never in git, logs or chat). */
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  /** Tokens per world day for all LLM jobs. "0" (default) keeps the gateway off. */
  LLM_DAILY_TOKEN_BUDGET?: string;
  /** Tokens per world day for scenario drafts (4-5), apart from the newspaper. "0" keeps drafts off. */
  LLM_SCENARIO_TOKEN_BUDGET?: string;
  /** Tokens per world day for the weekly ensemble story (4-6; used on Sundays only). "0" keeps it off. */
  LLM_ENSEMBLE_TOKEN_BUDGET?: string;
  /** Tokens per world day for the triage draft of feature requests (6-6). "0" keeps it off. */
  LLM_TRIAGE_TOKEN_BUDGET?: string;
}

export function gatewayConfig(env: Env): GatewayConfig {
  return { apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL, dailyTokenBudget: Number(env.LLM_DAILY_TOKEN_BUDGET ?? "0") || 0 };
}

export function scenarioGatewayConfig(env: Env): GatewayConfig {
  return { apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL, dailyTokenBudget: Number(env.LLM_SCENARIO_TOKEN_BUDGET ?? "0") || 0 };
}

export function ensembleGatewayConfig(env: Env): GatewayConfig {
  return { apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL, dailyTokenBudget: Number(env.LLM_ENSEMBLE_TOKEN_BUDGET ?? "0") || 0 };
}

export function triageGatewayConfig(env: Env): GatewayConfig {
  return { apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL, dailyTokenBudget: Number(env.LLM_TRIAGE_TOKEN_BUDGET ?? "0") || 0 };
}

export function ledgerOf(env: Env): LedgerApi {
  return env.LEDGER.get(env.LEDGER.idFromName("ledger")) as unknown as LedgerApi;
}

/** The world's daily jobs. Shared with development-entry.ts, which adds the development step after them. */
export async function runDailyJobs(env: Env): Promise<void> {
  const editNews: NewsEditor = (day, report, latest) => {
    const worldId = String(report.run_id ?? "").split(":")[0] ?? "world";
    const worldName = typeof report.world_name === "string" ? report.world_name : "この世界";
    return draftNews(gatewayConfig(env), ledgerOf(env), worldId, worldName, report as unknown as ReportForNews, latest);
  };
  const editScenario: ScenarioEditor = (_day, brief, latest) =>
    draftScenario(scenarioGatewayConfig(env), ledgerOf(env), String(brief.world_id ?? "world"), brief as unknown as ScenarioBrief, latest);
  const writeEnsemble: EnsembleWriter = (_day, src, latest) => draftEnsemble(ensembleGatewayConfig(env), ledgerOf(env), src as unknown as EnsembleSource, latest);
  const editTriage: TriageEditor = (_day, src, latest) => draftTriage(triageGatewayConfig(env), ledgerOf(env), src as unknown as TriageSource, latest);
  const r = await runDaily(env.GAME, console.log, editNews, editScenario, writeEnsemble, editTriage);
  console.log(`daily: ${r.done.length} done, ${r.failed.length} failed`);
}

export default {
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runDailyJobs(env));
  },
  async fetch(): Promise<Response> {
    return new Response("not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
