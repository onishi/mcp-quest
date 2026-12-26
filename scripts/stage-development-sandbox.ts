/** Temporary staging entrypoint. Only the dedicated test Cron can start the smoke. */
import scenario from "../world/scenarios/goblin_village.json";
import evolution, { type Env } from "../apps/evolution/src/index.js";
import { type SandboxEnv, DevelopmentSandbox } from "../apps/evolution/src/development-sandbox.js";
import type { RevisionTask } from "../apps/evolution/src/development-job.js";

export { EvolutionLedger } from "../apps/evolution/src/ledger-do.js";
export { DevelopmentSandbox };

export const smokeCron = "*/2 * * * *";
type Artifacts = Awaited<ReturnType<DevelopmentSandbox["artifacts"]>>;

interface SmokeEnv extends Omit<Env, "LEDGER">, SandboxEnv {
  SANDBOX: DurableObjectNamespace<DevelopmentSandbox>;
  SMOKE_TASK: string;
}

async function smoke(env: SmokeEnv) {
  if (env.DEVELOPMENT_LOCAL_NETNS) throw new Error("Staging smoke requires Cloudflare egress control.");
  const task = JSON.parse(env.SMOKE_TASK) as RevisionTask;
  const success = env.SANDBOX.getByName(task.taskId);
  // A saved result, including egress failure, prevents all future attempts with this ID.
  if (await success.artifacts()) return;
  const ledger = env.LEDGER.getByName("ledger");
  const started = Date.now();
  const before = await ledger.usage();
  const first = await success.run(task, [
    { text: JSON.stringify({ ...scenario, title: "Staging Sandbox smoke" }), inputTokens: 100, outputTokens: 100 },
    { text: JSON.stringify({ ...scenario, title: "Staging Sandbox smoke", version: scenario.version + 1 }),
      inputTokens: 210, outputTokens: 200, thoughtTokens: 90 },
  ]) as unknown as Artifacts;
  console.log("sandbox-staging-success", JSON.stringify({
    id: success.id.toString(), elapsedMs: Date.now() - started, reason: first?.reason,
    usage: first?.usage, running: first?.running, candidate: first?.validation?.ok && first.validation.report.candidate,
  }));
  if (first?.reason !== "complete" || first.running || !first.validation?.ok || !first.validation.bundle ||
    first.attempts.length !== 2 || first.usage?.calls !== 2 || first.usage.tokens !== 700 || first.usage.nanos !== 3_390_000) {
    throw new Error("Staging smoke stopped before further cases.");
  }
  const reloaded = await success.artifacts() as unknown as Artifacts;
  if (!reloaded?.validation?.ok || reloaded.validation.bundle !== first.validation.bundle || reloaded.running) {
    throw new Error("Saved candidate did not survive shutdown.");
  }

  const invalid = { ...task, taskId: task.taskId + "-invalid", baseCommit: "a".repeat(40) };
  const short = { ...task, taskId: task.taskId + "-timeout" };
  const cases = [
    { task: invalid, prefix: "read_base_failed", timeout: undefined },
    { task: short, prefix: "time_limit", timeout: 1000 },
  ];
  for (const item of cases) {
    const stub = env.SANDBOX.getByName(item.task.taskId);
    const start = Date.now();
    const result = await stub.run(item.task, [], item.timeout) as unknown as Artifacts;
    console.log("sandbox-staging-case", JSON.stringify({
      id: stub.id.toString(), elapsedMs: Date.now() - start, expected: item.prefix,
      reason: result?.reason, running: result?.running, usage: result?.usage,
    }));
    if (!result?.reason.startsWith(item.prefix) || result.running || result.usage?.calls !== 2) {
      throw new Error("Staging smoke stopped before further cases.");
    }
  }
  const after = await ledger.usage();
  const day = after[0]?.world_day;
  const historical = (rows: typeof before) => rows.filter((row) => row.world_day !== day).slice(0, 6);
  if (JSON.stringify(historical(before)) !== JSON.stringify(historical(after))) {
    throw new Error("Historical ledger rows changed during staging smoke.");
  }
  console.log("sandbox-staging-pass", JSON.stringify({
    reloaded: true, historicalDays: historical(before).length, elapsedMs: Date.now() - started,
  }));
}

export default {
  fetch: evolution.fetch,
  async scheduled(event, env, ctx) {
    if (event.cron === smokeCron) {
      await smoke(env);
      return;
    }
    if (event.cron === "0 19 * * *") await evolution.scheduled(event, env, ctx);
  },
} satisfies ExportedHandler<SmokeEnv>;
