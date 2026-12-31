/** Staging-only Wrangler config for the multi-day trial of 7-3. */
const dailyCron = "0 19 * * *";
/** 04:30 JST: a retry on the same world day, which must not start the job again. */
export const retryCron = "30 19 * * *";

export function trialConfig(raw: string, taskId: string, baseCommit: string) {
  if (!/^issue90-[a-z0-9-]{1,40}$/.test(taskId)) throw new Error("Expected a new issue90-* trial ID.");
  const config = JSON.parse(raw.slice(raw.indexOf("{")));
  if (config.name !== "mcp-quest-evolution" || config.services.length !== 1 ||
    config.services[0].service !== "mcp-quest-game" ||
    JSON.stringify(config.triggers.crons) !== JSON.stringify([dailyCron])) {
    throw new Error("Expected the staging Evolution Worker, its DailyGate and its normal Cron.");
  }
  if (Object.keys(config.vars).some((name) => name.includes("DEVELOPMENT"))) {
    throw new Error("Expected the normal staging configuration with development off.");
  }
  // The temporary file cannot select production.
  delete config.env;
  config.main = "../../scripts/stage-daily-development.ts";
  config.triggers.crons.push(retryCron);
  Object.assign(config.vars, {
    LLM_DEVELOPMENT_TOKEN_BUDGET: "160000",
    // One call per world day: the job cannot finish on the first day.
    LLM_DEVELOPMENT_CALL_LIMIT: "1",
    LLM_DEVELOPMENT_COST_NANODOLLARS: "1000000000",
    LLM_DEVELOPMENT_TIME_MS: "600000",
    LLM_DEVELOPMENT_INPUT_NANODOLLARS_PER_TOKEN: "1500",
    LLM_DEVELOPMENT_OUTPUT_NANODOLLARS_PER_TOKEN: "7500",
    DEVELOPMENT_DAILY: JSON.stringify({
      worldId: "eldia",
      tasks: [{ taskId, baseCommit, path: "world/scenarios/goblin_village.json", handoff: "staging daily trial with fake responses" }],
    }),
  });
  return config;
}

/** Deploys restart the Worker: keep 45 minutes before 04:00 JST and one hour after it free. */
export function deployAllowed(now: number) {
  const dayMs = 86_400_000;
  const untilDawn = (((19 * 3_600_000 - now) % dayMs) + dayMs) % dayMs;
  return untilDawn > 45 * 60_000 && untilDawn < 23 * 3_600_000;
}
