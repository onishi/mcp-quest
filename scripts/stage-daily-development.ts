/**
 * Temporary staging entrypoint for the multi-day trial of 7-3 (docs/operations.md).
 * The normal 04:00 JST Cron and one extra Cron the same morning run the unchanged daily path.
 * With one call per world day, the first response fails validation and stops the first day;
 * the second day must continue from it. Responses are fixed here, so no model is called.
 */
import scenario from "../world/scenarios/goblin_village.json";
import { describeDevelopment } from "../apps/evolution/src/development-daily.js";
import development, { type DevelopmentEntryEnv, scheduledWith } from "../apps/evolution/src/development-entry.js";
import type { DevelopmentRunner } from "../apps/evolution/src/development-daily.js";
import type { DevelopmentRun } from "../apps/evolution/src/development-runs.js";
import { ledgerOf } from "../apps/evolution/src/index.js";

export { DevelopmentSandbox, EvolutionLedger } from "../apps/evolution/src/development-entry.js";

const title = "Staging daily trial";
const responses = [
  { text: JSON.stringify({ ...scenario, title }), inputTokens: 100, outputTokens: 100 },
  { text: JSON.stringify({ ...scenario, title, version: scenario.version + 1 }), inputTokens: 210, outputTokens: 200, thoughtTokens: 90 },
];
const daily = scheduledWith(() => responses);

/** The stored rows and the container state, which the daily log line alone cannot show. */
async function report(env: DevelopmentEntryEnv) {
  const ledger = ledgerOf(env) as unknown as { developmentRuns(limit: number): Promise<DevelopmentRun[]> };
  const { tasks } = JSON.parse(env.DEVELOPMENT_DAILY!) as { tasks: [{ taskId: string }] };
  const [{ taskId }] = tasks;
  const sandbox = env.SANDBOX!.getByName(taskId) as unknown as DevelopmentRunner;
  const runs = (await ledger.developmentRuns(4)).filter((run) => run.task.taskId === taskId);
  const saved = await sandbox.artifacts();
  console.log("daily-trial", JSON.stringify({
    runs: runs.map((run) => describeDevelopment({ status: "recorded", run })),
    busy: await sandbox.busy(),
    savedResponses: saved?.attempts.length ?? 0,
    candidate: saved?.validation?.ok ? saved.validation.report.candidate : null,
    bundle: saved?.validation?.ok ? saved.validation.bundle.length > 0 : false,
  }));
}

export default {
  fetch: development.fetch,
  async scheduled(event, env, ctx) {
    const work: Promise<unknown>[] = [];
    await daily(event, env, {
      waitUntil(promise: Promise<unknown>) {
        work.push(promise);
        ctx.waitUntil(promise);
      },
    } as ExecutionContext);
    ctx.waitUntil(Promise.allSettled(work).then(() => report(env))
      .catch((error: Error) => console.error(`daily-trial: report failed (${error.name})`)));
  },
} satisfies ExportedHandler<DevelopmentEntryEnv>;
