/**
 * The daily development step (phase 7, 7-3). It runs after the world's daily jobs and never
 * affects them. Off unless DEVELOPMENT_DAILY, every development limit, the Sandbox binding and
 * a source of responses are all present. Real model calls are not connected here: a deployment
 * passes fake responses, and without them nothing is claimed, started or spent.
 */
import { z } from "zod";
import { revisionTaskSchema } from "../../../scripts/scenario-revision-task.js";
import { developmentLimits, type DevelopmentEnv } from "./development-budget.js";
import { nextStep, type RevisionTask } from "./development-job.js";
import { type DevelopmentClaim, type DevelopmentOutcome, type DevelopmentRun, reasonCode } from "./development-runs.js";
import type { DevelopmentSandbox, FakeRevisionResponse } from "./development-sandbox.js";

type Artifacts = Awaited<ReturnType<DevelopmentSandbox["artifacts"]>>;
export type RevisionResponses = (task: RevisionTask) => FakeRevisionResponse[] | undefined;

/** The one-off trial of 2026-12-30 must never run again (docs/operations.md). */
const retiredTasks = ["issue12-escort-herbs"];

const dailySchema = z.object({
  /** Same world ID as the daily jobs' runId. */
  worldId: z.string().regex(/^[a-z0-9_-]+$/),
  /** Tasks approved by a human, in priority order. Removing one withdraws its approval. */
  tasks: z.array(revisionTaskSchema).max(10)
    .refine((tasks) => new Set(tasks.map((task) => task.taskId)).size === tasks.length, "Task IDs must be unique.")
    .refine((tasks) => tasks.every((task) => !retiredTasks.includes(task.taskId)), "A retired task ID cannot run again."),
}).strict();

export interface DailyDevelopmentEnv extends DevelopmentEnv {
  /** Operator-approved tasks as JSON (docs/operations.md). Unset by default. */
  DEVELOPMENT_DAILY?: string;
}

export interface DevelopmentRunsApi {
  claimDevelopment(worldId: string, approved: RevisionTask[]): Promise<DevelopmentClaim>;
  finishDevelopment(runId: string, outcome: DevelopmentOutcome): Promise<void>;
}

export interface DevelopmentRunner {
  busy(): Promise<boolean>;
  artifacts(): Promise<Artifacts>;
  run(task: RevisionTask, responses: FakeRevisionResponse[], timeoutMs: undefined, runId: string): Promise<Artifacts>;
}

export type DailyDevelopmentResult =
  | { status: "disabled"; reason: "not_configured" | "invalid_configuration" | "limits" | "no_responses" }
  | { status: "idle" }
  | { status: "in_progress" | "waiting"; run: DevelopmentRun; reason?: string }
  | { status: "recorded" | "finished"; run: DevelopmentRun };

/** What a later day needs to know. Work saved by another run is reported, but its stop reason is not reused. */
export function outcomeOf(run: DevelopmentRun, saved: Artifacts): DevelopmentOutcome {
  const own = saved?.runId === run.runId;
  const settled = saved && own && saved.reason !== "pending";
  const work = {
    candidate: saved?.validation?.ok ? saved.validation.report.candidate : null,
    completed: saved?.completed ?? [],
    failed: saved?.failed ?? null,
  };
  // The checkpoint takes the approved base only after comparing the scenario. Until then its checks belong to the old one.
  const otherBase = saved && saved.task.baseCommit !== run.task.baseCommit;
  return {
    reason: settled ? saved.reason : "interrupted",
    next: settled ? saved.next : "resume",
    savedResponses: saved?.attempts.length ?? 0,
    ...(otherBase ? {
      candidate: null, completed: [], failed: null,
      unrun: [...work.completed, ...(work.failed ? [work.failed] : []), ...saved.unrun],
      previousWork: { baseCommit: saved.task.baseCommit, ...work },
    } : { ...work, unrun: saved?.unrun ?? [], previousWork: null }),
    usage: own ? saved!.usage : null,
  };
}

export async function runDailyDevelopment(options: {
  env: DailyDevelopmentEnv;
  runs: DevelopmentRunsApi;
  runner: (taskId: string) => DevelopmentRunner;
  responses?: RevisionResponses;
}): Promise<DailyDevelopmentResult> {
  const { env, runs, runner, responses } = options;
  if (!env.DEVELOPMENT_DAILY) return { status: "disabled", reason: "not_configured" };
  let config: z.infer<typeof dailySchema>;
  try {
    config = dailySchema.parse(JSON.parse(env.DEVELOPMENT_DAILY));
  } catch {
    return { status: "disabled", reason: "invalid_configuration" };
  }
  if (!Object.values(developmentLimits(env)).every(Boolean)) return { status: "disabled", reason: "limits" };
  if (!responses) return { status: "disabled", reason: "no_responses" };

  let claim = await runs.claimDevelopment(config.worldId, config.tasks);
  if (claim.kind === "unsettled") {
    // The Worker stopped before it could record the result. The Sandbox kept the work.
    const { run } = claim;
    const sandbox = runner(run.task.taskId);
    if (await sandbox.busy()) return { status: "in_progress", run };
    await runs.finishDevelopment(run.runId, outcomeOf(run, await sandbox.artifacts()));
    claim = await runs.claimDevelopment(config.worldId, config.tasks);
  }
  switch (claim.kind) {
    case "idle":
      return { status: "idle" };
    case "unsettled":
      return { status: "in_progress", run: claim.run };
    case "recorded":
      return { status: claim.run.status === "running" ? "in_progress" : "recorded", run: claim.run };
    case "waiting":
      return { status: "waiting", run: claim.run, reason: claim.reason };
  }
  const { run } = claim;
  // If this call is cut off, the row stays "running" and a later world day settles it from the saved work.
  const sandbox = runner(run.task.taskId);
  let outcome: DevelopmentOutcome;
  try {
    outcome = outcomeOf(run, await sandbox.run(run.task, responses(run.task) ?? [], undefined, run.runId));
  } catch (error) {
    // The Sandbox refused before any work: it holds this task ID for another path. Trying again cannot help.
    if (!(error as Error).message.includes("approval_changed")) throw error;
    outcome = { ...outcomeOf(run, null), reason: "approval_changed", next: nextStep("approval_changed") };
  }
  await runs.finishDevelopment(run.runId, outcome);
  return { status: "finished", run: { ...run, status: outcome.reason === "complete" ? "complete" : "stopped", outcome } };
}

/** One line for the Worker log: IDs, counts and reasons only, never prompts or responses. */
export function describeDevelopment(result: DailyDevelopmentResult): string {
  if (result.status === "disabled") return `development: disabled (${result.reason})`;
  if (result.status === "idle") return "development: no approved task to run";
  const { run } = result;
  const parts = [`development: ${run.runId} ${result.status}`, `task=${run.task.taskId}`];
  if (run.resumedFrom) parts.push(`resumed_from=${run.resumedFrom}`);
  if ("reason" in result && result.reason) parts.push(`waiting_for=${result.reason}`);
  if (run.outcome) {
    const { outcome } = run;
    parts.push(`reason=${reasonCode(outcome.reason)}`, `next=${outcome.next}`, `saved_responses=${outcome.savedResponses}`,
      `checks=${outcome.completed.join(",") || "none"}`);
    if (outcome.candidate) parts.push(`candidate=${outcome.candidate}`);
    if (outcome.previousWork) {
      parts.push(`previous_base=${outcome.previousWork.baseCommit}`, `previous_candidate=${outcome.previousWork.candidate ?? "none"}`);
    }
    if (outcome.usage) parts.push(`calls=${outcome.usage.calls}`, `tokens=${outcome.usage.tokens}`, `nanodollars=${outcome.usage.nanos}`);
  }
  return parts.join(" ");
}
