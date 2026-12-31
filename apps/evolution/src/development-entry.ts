// Opt-in Evolution entrypoint for a deployment that has the Sandbox binding.
import { reasonCode } from "./development-runs.js";
import { describeDevelopment, runDailyDevelopment, type DailyDevelopmentEnv, type DevelopmentRunner, type DevelopmentRunsApi, type RevisionResponses } from "./development-daily.js";
import type { DevelopmentSandbox } from "./development-sandbox.js";
import evolution, { ledgerOf, runDailyJobs, type Env } from "./index.js";

export { EvolutionLedger } from "./index.js";
export { DevelopmentSandbox } from "./development-sandbox.js";

export interface DevelopmentEntryEnv extends Env, DailyDevelopmentEnv {
  SANDBOX?: DurableObjectNamespace<DevelopmentSandbox>;
}

/** Never throws: a development failure stays in the log and in the run record. */
async function developmentStep(env: DevelopmentEntryEnv, responses?: RevisionResponses) {
  const { SANDBOX } = env;
  if (!SANDBOX || !env.DEVELOPMENT_DAILY) return;
  try {
    const result = await runDailyDevelopment({
      env, responses,
      runs: ledgerOf(env) as unknown as DevelopmentRunsApi,
      runner: (taskId) => SANDBOX.getByName(taskId) as unknown as DevelopmentRunner,
    });
    console.log(describeDevelopment(result));
  } catch (error) {
    console.error(`development: interrupted (${reasonCode((error as Error).message)})`);
  }
}

/**
 * The daily jobs, then the development step whatever their result. The default export passes no
 * responses, so the step stays off until a deployment supplies fake ones (docs/operations.md).
 */
export function scheduledWith(responses?: RevisionResponses) {
  return async (_event: ScheduledController, env: DevelopmentEntryEnv, ctx: ExecutionContext): Promise<void> => {
    const daily = runDailyJobs(env);
    ctx.waitUntil(daily);
    ctx.waitUntil(daily.catch(() => {}).then(() => developmentStep(env, responses)));
  };
}

export default {
  scheduled: scheduledWith(),
  fetch: evolution.fetch,
} satisfies ExportedHandler<DevelopmentEntryEnv>;
