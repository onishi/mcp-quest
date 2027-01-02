import { escortScope } from "./escort-trial.js";
import { Files } from "@cloudflare/sandbox";
import { DurableObject } from "cloudflare:workers";
import { revisionTaskSchema } from "../../../scripts/scenario-revision-task.js";
import { developmentLimits, type DevelopmentEnv } from "./development-budget.js";
import { nextStep, reviseScenario, type DevelopmentCheckpoint, type RevisionTask, type Validation } from "./development-job.js";
import type { EvolutionLedger } from "./ledger-do.js";

export interface SandboxEnv extends DevelopmentEnv {
  LEDGER: DurableObjectNamespace<EvolutionLedger>;
  DEVELOPMENT_LOCAL_NETNS?: string;
  DEVELOPMENT_LIVE_TRIAL?: string;
  GEMINI_API_KEY?: string;
}

export interface FakeRevisionResponse {
  text: string;
  inputTokens: number;
  outputTokens: number;
  thoughtTokens?: number;
}

const script = "/workspace/source/scripts/sandbox-scenario-revision.ts";
const taskPath = "/tmp/revision-task.json";
const responsePath = "/tmp/revision-response.json";
const validationChecks = ["scope", "version", "compile", "reachability"];

export class DevelopmentSandbox extends DurableObject<SandboxEnv> {
  private active = false;

  private readState() {
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS revision_state (id INTEGER PRIMARY KEY, data TEXT NOT NULL)");
    const row = this.ctx.storage.sql.exec<{ data: string }>("SELECT data FROM revision_state WHERE id = 1").toArray()[0];
    return row ? JSON.parse(row.data) as DevelopmentCheckpoint : undefined;
  }

  /** Internal RPC for a trusted operator-selected task. There is no HTTP entry point. */
  async run(taskInput: RevisionTask, fixtures: FakeRevisionResponse[] | undefined, timeoutMs?: number, dailyRunId?: string) {
    const task = revisionTaskSchema.parse(taskInput);
    if (this.active) throw new Error("already_running");
    this.active = true;
    try {
      return await this.runTask(task, fixtures, timeoutMs, dailyRunId);
    } finally {
      this.active = false;
    }
  }

  /** True while a run or its container is still alive. A saved checkpoint is final only when this is false. */
  async busy() {
    return this.active || (this.ctx.container?.running ?? false);
  }

  private async runTask(task: RevisionTask, fixtures: FakeRevisionResponse[] | undefined, timeoutMs?: number, dailyRunId?: string) {
    const limits = developmentLimits(this.env);
    const ledger = this.env.LEDGER.getByName("ledger");
    const container = this.ctx.container;
    const prior = this.readState();
    const dailyDay = dailyRunId?.split(":")[1];
    if (fixtures === undefined && prior) return this.artifacts();
    // A renewed approval may move the same task to a new base or update its handoff, never its target.
    if (prior && (prior.task.taskId !== task.taskId || prior.task.path !== task.path)) throw new Error("approval_changed");
    if (prior?.validation?.ok && prior.reason === "complete" && prior.task.baseCommit === task.baseCommit) {
      if (dailyRunId) {
        // The candidate was finished outside this run: report it as this run's result, without any new work.
        this.ctx.storage.sql.exec("INSERT OR REPLACE INTO revision_state VALUES (1, ?)", JSON.stringify({ ...prior, runId: dailyRunId }));
        await this.ctx.storage.put("day", dailyDay!);
      }
      return this.artifacts();
    }
    const state: DevelopmentCheckpoint = prior ?? { task, attempts: [], reason: "pending", next: "resume" };
    const save = async () => {
      this.ctx.storage.sql.exec("INSERT OR REPLACE INTO revision_state VALUES (1, ?)", JSON.stringify(state));
    };
    const live = fixtures === undefined;
    if (live && (this.env.DEVELOPMENT_LIVE_TRIAL !== "1" || this.env.DEVELOPMENT_LOCAL_NETNS ||
        !this.env.GEMINI_API_KEY || task.taskId !== "issue12-escort-herbs" ||
        task.path !== "world/scenarios/escort_herbs.json")) {
      throw new Error("live_development_disabled");
    }
    // Mark the run before any work, so an abrupt stop is not mistaken for the previous run's result.
    state.reason = "pending";
    state.next = "resume";
    state.runId = dailyRunId;
    if (dailyRunId) await this.ctx.storage.put("day", dailyDay!);
    await save();
    if (!container || !Object.values(limits).every(Boolean)) {
      state.reason = "disabled";
      await save();
      return this.artifacts();
    }
    const lease = crypto.randomUUID();
    const slot = await ledger.beginDevelopment(lease, timeoutMs, dailyDay);
    if (!slot) {
      state.reason = "time_limit";
      await save();
      return this.artifacts();
    }
    // A daily run keeps its own world day, so another day's usage is never reported as its own.
    if (!dailyDay) await this.ctx.storage.put("day", slot.day);
    let signal: AbortSignal | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (dailyDay && slot.day !== dailyDay) throw new Error("time_limit");
      await this.ctx.storage.setAlarm(slot.deadline);
      const remaining = slot.deadline - Date.now();
      if (remaining <= 0) throw new Error("time_limit");
      const controller = new AbortController();
      signal = controller.signal;
      timer = setTimeout(() => controller.abort(new DOMException("time_limit", "TimeoutError")), remaining);
      // Losing the container is worth another day; a command that ran and failed is not.
      const contained = async <T>(work: () => T | Promise<T>): Promise<T> => {
        try {
          return await work();
        } catch (error) {
          throw new Error(`container_stopped: ${(error as Error).message}`);
        }
      };
      if (container.running) await contained(() => container.destroy());
      signal.throwIfAborted();
      await contained(async () => {
        container.start({ image: container.images.workspace, instance: "basic", enableInternet: false });
        await container.setInactivityTimeout(live ? remaining : Math.min(60_000, remaining));
      });
      const files = new Files(container);
      const execute = async (args: string[], stage: string) => {
        // Local Wrangler may keep Docker's egress route despite enableInternet: false.
        const command = this.env.DEVELOPMENT_LOCAL_NETNS === "1" ? ["unshare", "--net", "--", ...args] : args;
        const output = await contained(async () => (await container.exec(command, { signal, cwd: "/workspace/source" })).output());
        signal!.throwIfAborted();
        if (output.exitCode !== 0) throw new Error(`${stage}_failed: ${new TextDecoder().decode(output.stderr).slice(0, 800)}`);
        return new TextDecoder().decode(output.stdout);
      };
      // Test egress before transferring the task or any response.
      await execute(["node", "/workspace/source/scripts/check-development-egress.mjs"], "egress_probe");
      await contained(() => files.writeFile(taskPath, JSON.stringify(task)));
      let step = 0;
      const transport: typeof fetch | undefined = fixtures && (async () => {
        const fixture = fixtures[step]!;
        const { inputTokens, outputTokens, thoughtTokens = 0 } = fixture;
        return Response.json({
          candidates: [{ content: { parts: [{ text: fixture.text }] } }],
          usageMetadata: {
            promptTokenCount: inputTokens, candidatesTokenCount: outputTokens,
            thoughtsTokenCount: thoughtTokens, totalTokenCount: inputTokens + outputTokens + thoughtTokens,
          },
        });
      });
      await reviseScenario({
        task, state, save, deadline: slot.deadline, tokens: limits.tokens, transport,
        liveGateway: live ? { apiKey: this.env.GEMINI_API_KEY, model: "gemini-3.8-flash", dailyTokenBudget: limits.tokens } : undefined,
        checkScope: live ? escortScope : undefined,
        runId: dailyRunId ?? `local:${slot.day}:development`,
        source: () => execute(["node", "--import", "tsx", script, taskPath], "read_base"),
        validate: async (response) => {
          await contained(() => files.writeFile(responsePath, response));
          return JSON.parse(await execute(["node", "--import", "tsx", script, taskPath, responsePath], "validation_command")) as Validation;
        },
        ledger: {
          reserve: (runId, attempt, model, _tokens, split) => {
            if (live && split!.input > 48_000) return Promise.resolve({ ok: false as const, reason: "budget" as const, remaining: 48_000 });
            step = attempt === "revision-1" ? 0 : 1;
            // Stop before reserving: a reserved step is never requested again.
            if (fixtures && !fixtures[step]) throw new Error("response_missing");
            return ledger.reserveDevelopment(lease, runId, `${this.ctx.id}:${attempt}`, model, split!);
          },
          settle: (runId, attempt, _tokens, status, error, split) =>
            ledger.settleDevelopment(runId, `${this.ctx.id}:${attempt}`, split!, status, error),
        },
      });
      state.reason = "complete";
      state.next = "review_candidate";
    } catch (error) {
      state.reason = signal?.aborted ? "time_limit" : (live && !["disabled", "validation_failed", "budget", "call_limit", "cost_limit", "time_limit", "done", "error",
        "response_too_large"].includes((error as Error).message) ? "trial_failed" : (error as Error).message);
      state.next = nextStep(state.reason);
    } finally {
      // Aborting commands of a container that is already gone can surface as an uncaught "Network connection lost".
      clearTimeout(timer);
      try {
        if (container.running) await container.destroy();
        await this.ctx.storage.deleteAlarm();
        await ledger.endDevelopment(lease);
      } catch {
        state.reason = "cleanup_failed";
        state.next = "verify_container_stopped";
      } finally {
        await save();
      }
    }
    return this.artifacts();
  }

  async alarm() {
    const container = this.ctx.container;
    if (container?.running) await container.destroy();
  }

  async artifacts() {
    const state = this.readState();
    if (!state) return null;
    const day = await this.ctx.storage.get<string>("day");
    const usage = day ? await this.env.LEDGER.getByName("ledger").developmentUsage(day) : null;
    const completed = state.validation?.ok ? state.validation.report.checks : state.validation?.failure.checks ?? [];
    const failed = state.validation?.ok === false ? state.validation.failure.failed : undefined;
    return {
      ...state,
      measurements: state.measurements?.map((call) => {
        const { input, output } = developmentLimits(this.env);
        return {
          ...call,
          reservedNanos: call.reserved.input * input + call.reserved.output * output,
          usedNanos: call.inputTokens === null || call.outputTokens === null || call.thoughtTokens === null
            ? null : call.inputTokens * input + (call.outputTokens + call.thoughtTokens) * output,
        };
      }),
      candidateDiff: state.validation?.ok ? "validation.bundle" : state.attempts.length ? "attempts" : null,
      completed, failed, unrun: validationChecks.filter((check) => !completed.includes(check) && failed !== check),
      usage, running: this.ctx.container?.running ?? false,
    };
  }
}
