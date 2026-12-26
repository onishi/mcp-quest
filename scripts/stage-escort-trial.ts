import evolution, { type Env } from "../apps/evolution/src/index.js";
import { DevelopmentSandbox, type SandboxEnv } from "../apps/evolution/src/development-sandbox.js";
import { worldDay } from "../apps/evolution/src/ledger.js";
import { revisionTaskSchema } from "./scenario-revision-task.js";

export { EvolutionLedger } from "../apps/evolution/src/ledger-do.js";
export { DevelopmentSandbox };

interface TrialEnv extends Omit<Env, "LEDGER">, SandboxEnv {
  SANDBOX: DurableObjectNamespace<DevelopmentSandbox>;
  TRIAL_COMMIT: string;
  TRIAL_PREVIOUS_DAY: string;
}

export default {
  fetch: evolution.fetch,
  async scheduled(event, env, ctx) {
    if (event.cron === "0 19 * * *") return evolution.scheduled(event, env, ctx);
    if (event.cron !== "*/2 * * * *" || env.DEVELOPMENT_LIVE_TRIAL !== "1") return;
    const now = Date.now();
    const previous = worldDay(new Date(now - 86_400_000));
    const boundary = Date.parse(worldDay(new Date(now)) + "T19:00:00Z");
    if (previous !== env.TRIAL_PREVIOUS_DAY || now < Date.parse("2026-12-26T19:00:00Z") || boundary - now < 600_000) return;
    const pending = await env.GAME.pendingDays();
    if (!pending.ok || !pending.result || pending.result.includes(previous)) {
      console.log("escort-trial-blocked");
      return;
    }
    const task = revisionTaskSchema.parse({
      taskId: "issue12-escort-herbs",
      baseCommit: env.TRIAL_COMMIT,
      path: "world/scenarios/escort_herbs.json",
      handoff: "狼の障害を越えた直後、同じ場面でヨハンに話しかけると短い会話が1回起きる。ほかの内容は変えない。",
    });
    const stub = env.SANDBOX.getByName(task.taskId);
    let result;
    try {
      result = await stub.run(task, undefined) as unknown as Awaited<ReturnType<DevelopmentSandbox["artifacts"]>>;
    } catch {
      return;
    }
    if (!result || result.reason === "pending") return;
    const accepted = result.validation?.ok === true;
    console.log("escort-trial-result", JSON.stringify({
      baseCommit: result.task.baseCommit,
      reason: result.reason,
      running: result.running,
      usage: result.usage,
      measurements: result.measurements,
      checks: accepted ? ["escort_scope", ...result.completed] : result.completed,
      failed: result.failed,
      // Only the validated addition is needed to reproduce the candidate.
      trigger: accepted ? JSON.parse(result.attempts.at(-1)!).triggers.at(-1) : null,
    }));
  },
} satisfies ExportedHandler<TrialEnv>;
