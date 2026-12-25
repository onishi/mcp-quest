/** Isolated local Wrangler scheduled handler used only by the smoke test. */
import { DevelopmentSandbox, type SandboxEnv } from "../apps/evolution/src/development-sandbox.js";
export { DevelopmentSandbox };
export { EvolutionLedger } from "../apps/evolution/src/ledger-do.js";

type Artifacts = Awaited<ReturnType<DevelopmentSandbox["artifacts"]>>;

interface SmokeEnv extends SandboxEnv {
  SANDBOX: DurableObjectNamespace<DevelopmentSandbox>;
  SMOKE_TASK: string;
  SMOKE_TIMEOUT?: string;
  SMOKE_SCENARIO: string;
}

export default {
  async scheduled(_event, env) {
    const task = JSON.parse(env.SMOKE_TASK);
    const scenario = JSON.parse(env.SMOKE_SCENARIO);
    const stub = env.SANDBOX.getByName(task.taskId);
    if (env.SMOKE_TIMEOUT === "1") {
      const result = await stub.run(task, []) as unknown as Artifacts;
      if (result?.reason !== "time_limit" || result.running || result.usage?.calls !== 0) {
        throw new Error("Timed-out Sandbox did not stop: " + result?.reason);
      }
      console.log("Sandbox smoke passed: timeout stopped the container before a model call.");
      return;
    }
    const first = await stub.run(task, [
      { text: JSON.stringify({ ...scenario, title: "Sandbox smoke" }), inputTokens: 100, outputTokens: 100 },
      { text: JSON.stringify({ ...scenario, title: "Sandbox smoke", version: scenario.version + 1 }),
        inputTokens: 210, outputTokens: 200, thoughtTokens: 90 },
    ]) as unknown as Artifacts;
    if (!first || !("validation" in first) || first.reason !== "complete" ||
      !first.validation?.ok || !first.validation.bundle || first.running ||
      first.usage?.calls !== 2 || first.usage.tokens !== 700 || first.usage.nanos !== 3_390_000) {
      console.error("Sandbox smoke failed", first?.reason, first && "usage" in first ? first.usage : null);
      throw new Error("Sandbox smoke did not finish, settle, and stop.");
    }
    const replay = await stub.run(task, []) as unknown as Artifacts;
    if (!replay || !("validation" in replay) || !replay.validation?.ok ||
      replay.validation.report.candidate !== first.validation.report.candidate || replay.usage?.calls !== 2) {
      throw new Error("Saved candidate was not reusable after shutdown.");
    }
    const invalid = { ...task, taskId: "local-invalid", baseCommit: "a".repeat(40) };
    const rejected = await env.SANDBOX.getByName(invalid.taskId).run(invalid, []) as unknown as Artifacts;
    if (!rejected?.reason.startsWith("read_base_failed") || rejected.running || rejected.usage?.calls !== 2) {
      throw new Error("Failed Sandbox did not stop before a model call.");
    }
    console.log("Sandbox smoke passed: egress blocked, repair and settlement verified, artifacts persisted, successful and failed containers stopped.");
  },
} satisfies ExportedHandler<SmokeEnv>;
