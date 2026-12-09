/**
 * DailyGate (phase 3, 3-1): the only way the evolution Worker reaches the
 * world. A WorkerEntrypoint is callable through a service binding only, never
 * over HTTP, so it adds no public surface. It exposes the daily commands and
 * nothing else: no player tools, no admin operations, no console data.
 *
 * The game Worker never calls evolution (no binding in that direction), so
 * the LLM-Free Runtime is unchanged: daily jobs are started by evolution's Cron.
 */
import { WorkerEntrypoint } from "cloudflare:workers";
import { type Env, worldStub } from "./env.js";

export class DailyGate extends WorkerEntrypoint<Env> {
  /** Finished world days without a completed snapshot, oldest first (at most the last 7). */
  pendingDays() {
    return worldStub(this.env).dailyPendingDays();
  }

  /** Snapshot one finished world day. Idempotent: a completed day returns its first result. */
  snapshot(day: string) {
    if (typeof day !== "string" || day.length > 10) return { ok: false, error: { code: "INVALID_INPUT", message: "world day must be YYYY-MM-DD" } };
    return worldStub(this.env).dailySnapshot(day);
  }

  /** The fixed-form world report of one finished world day (3-2). Idempotent like the snapshot. */
  report(day: string) {
    if (typeof day !== "string" || day.length > 10) return { ok: false, error: { code: "INVALID_INPUT", message: "world day must be YYYY-MM-DD" } };
    return worldStub(this.env).dailyReport(day);
  }
}
