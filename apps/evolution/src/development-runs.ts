/**
 * Daily development runs (phase 7, 7-3). One row per worldId:worldDay:development, so a
 * retry on the same world day never starts the job again. A task keeps its ID across days:
 * the oldest unfinished task comes before a new one, and only while a human still approves it.
 * Synchronous operations; EvolutionLedger wraps each claim in one transaction.
 */
import { type LedgerSql, worldDay } from "./ledger.js";
import type { RevisionTask } from "./development-job.js";

export interface DevelopmentOutcome {
  /** "complete", or why the run stopped. */
  reason: string;
  /** "resume" continues on a later world day; anything else waits for a human. */
  next: string;
  /** Candidate commit of a validated revision (its bundle stays in the DevelopmentSandbox storage). */
  candidate: string | null;
  /** Model responses saved so far. They are reused, never requested again. */
  savedResponses: number;
  completed: string[];
  failed: string | null;
  unrun: string[];
  /** Work kept from another base. It says nothing about this run's approved base. */
  previousWork: { baseCommit: string; candidate: string | null; completed: string[]; failed: string | null } | null;
  /** Development usage of the run's world day, as counted by the ledger. */
  usage: { calls: number; tokens: number; nanos: number; elapsedMs: number } | null;
}

export interface DevelopmentRun {
  runId: string;
  worldDay: string;
  task: RevisionTask;
  status: "running" | "stopped" | "complete";
  /** The run of an earlier world day that this one continues. */
  resumedFrom: string | null;
  outcome: DevelopmentOutcome | null;
}

export type DevelopmentClaim =
  /** The caller owns today's run and must start it. */
  | { kind: "start"; run: DevelopmentRun }
  /** Today's run already exists (finished or not): do nothing. */
  | { kind: "recorded"; run: DevelopmentRun }
  /** A run of an earlier day never reported its result: settle it from the saved work, then claim again. */
  | { kind: "unsettled"; run: DevelopmentRun }
  /** The unfinished task needs a human before it may continue. Nothing is recorded or spent. */
  | { kind: "waiting"; reason: "review" | "approval_mismatch" | "no_progress"; run: DevelopmentRun }
  | { kind: "idle" };

interface Row {
  run_id: string;
  world_day: string;
  task: string;
  status: DevelopmentRun["status"];
  resumed_from: string | null;
  outcome: string | null;
}

const toRun = (row: Row): DevelopmentRun => ({
  runId: row.run_id,
  worldDay: row.world_day,
  task: JSON.parse(row.task) as RevisionTask,
  status: row.status,
  resumedFrom: row.resumed_from,
  outcome: row.outcome === null ? null : JSON.parse(row.outcome) as DevelopmentOutcome,
});

const sameApproval = (a: RevisionTask, b: RevisionTask) =>
  a.taskId === b.taskId && a.baseCommit === b.baseCommit && a.path === b.path && a.handoff === b.handoff;

/** The stable part of a reason. Detail such as a command's stderr follows the first colon. */
export function reasonCode(reason: string) {
  const code = reason.split(":")[0]!;
  return /^[a-z_]+$/.test(code) ? code : "unexpected_error";
}

/** Consecutive runs that may stop with nothing new saved or checked before a human looks. */
const stalledRuns = 3;

function stalled(runs: DevelopmentRun[], approval: RevisionTask) {
  const recent = runs.slice(-stalledRuns);
  const progress = (run: DevelopmentRun) =>
    JSON.stringify([run.outcome?.savedResponses, run.outcome?.completed, run.outcome?.failed]);
  return recent.length === stalledRuns &&
    recent.every((run) => sameApproval(run.task, approval) && progress(run) === progress(recent[0]!));
}

export class DevelopmentRuns {
  constructor(private readonly sql: LedgerSql, private readonly now = Date.now) {}

  init() {
    this.sql.run(`CREATE TABLE IF NOT EXISTS development_runs (
      run_id TEXT PRIMARY KEY, world_id TEXT NOT NULL, world_day TEXT NOT NULL, task_id TEXT NOT NULL,
      task TEXT NOT NULL, status TEXT NOT NULL, resumed_from TEXT, outcome TEXT,
      started_at TEXT NOT NULL, finished_at TEXT
    )`);
  }

  /** Decide what today's run does. `approved` is the operator's current list, in priority order. */
  claim(worldId: string, approved: RevisionTask[]): DevelopmentClaim {
    const now = new Date(this.now());
    const day = worldDay(now);
    const runId = `${worldId}:${day}:development`;
    const rows = this.sql.all<Row>(
      "SELECT run_id, world_day, task, status, resumed_from, outcome FROM development_runs WHERE world_id = ? ORDER BY world_day", worldId,
    ).map(toRun);
    const today = rows.find((run) => run.runId === runId);
    if (today) return { kind: "recorded", run: today };
    const unsettled = rows.find((run) => run.status === "running");
    if (unsettled) return { kind: "unsettled", run: unsettled };

    // A Map keeps the position of the first run, so older tasks stay ahead, and holds the latest run.
    const latest = new Map<string, DevelopmentRun>();
    for (const run of rows) latest.set(run.task.taskId, run);
    let task: RevisionTask | undefined;
    let previous: DevelopmentRun | undefined;
    for (const run of latest.values()) {
      if (run.status === "complete") continue;
      const approval = approved.find((item) => item.taskId === run.task.taskId);
      if (!approval) continue; // Approval withdrawn: keep the record, let the next task proceed.
      if (approval.path !== run.task.path) return { kind: "waiting", reason: "approval_mismatch", run };
      // After a stop that needs a human, only a changed approval lets the task continue.
      if (run.outcome?.next !== "resume" && sameApproval(approval, run.task)) return { kind: "waiting", reason: "review", run };
      if (stalled(rows.filter((item) => item.task.taskId === approval.taskId), approval)) {
        return { kind: "waiting", reason: "no_progress", run };
      }
      task = approval;
      previous = run;
      break;
    }
    task ??= approved.find((item) => !latest.has(item.taskId));
    if (!task) return { kind: "idle" };
    this.sql.run(
      "INSERT INTO development_runs VALUES (?, ?, ?, ?, ?, 'running', ?, NULL, ?, NULL)",
      runId, worldId, day, task.taskId, JSON.stringify(task), previous?.runId ?? null, now.toISOString(),
    );
    return { kind: "start", run: { runId, worldDay: day, task, status: "running", resumedFrom: previous?.runId ?? null, outcome: null } };
  }

  /** Record the result once. A run that already has one keeps it. */
  finish(runId: string, outcome: DevelopmentOutcome) {
    this.sql.run(
      "UPDATE development_runs SET status = ?, outcome = ?, finished_at = ? WHERE run_id = ? AND status = 'running'",
      outcome.reason === "complete" ? "complete" : "stopped", JSON.stringify(outcome), new Date(this.now()).toISOString(), runId,
    );
  }

  list(limit = 7) {
    return this.sql.all<Row>(
      "SELECT run_id, world_day, task, status, resumed_from, outcome FROM development_runs ORDER BY world_day DESC, run_id LIMIT ?", limit,
    ).map(toRun);
  }
}
