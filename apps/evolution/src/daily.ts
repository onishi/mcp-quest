/**
 * The daily run (phase 3, 3-1 and 3-2): for every finished world day whose
 * jobs are not all completed, oldest first: the snapshot, then the fixed-form
 * world report. Safe to run any number of times:
 * the world returns the first result of a completed day and writes nothing.
 * A failed day is logged and retried by the next run (it stays pending).
 */
export interface RpcResult<T> {
  ok: boolean;
  result?: T;
  error?: { code: string; message: string };
}

export interface DailyGateApi {
  pendingDays(): Promise<RpcResult<string[]>>;
  snapshot(day: string): Promise<RpcResult<Record<string, unknown>>>;
  report(day: string): Promise<RpcResult<Record<string, unknown>>>;
}

export interface DailyRunReport {
  days: string[];
  done: Array<{ day: string; replayed: boolean; events: unknown; public_facts_established: unknown; quiet: boolean }>;
  failed: Array<{ day: string; error: string }>;
}

export async function runDaily(gate: DailyGateApi, log: (line: string) => void = console.log): Promise<DailyRunReport> {
  const report: DailyRunReport = { days: [], done: [], failed: [] };
  const pending = await gate.pendingDays();
  if (!pending.ok || !pending.result) {
    report.failed.push({ day: "*", error: pending.error?.message ?? "pendingDays failed" });
    log(`daily: could not list pending days: ${pending.error?.code ?? "?"}`);
    return report;
  }
  report.days = pending.result;
  for (const day of pending.result) {
    try {
      const r = await gate.snapshot(day);
      if (!r.ok || !r.result) throw new Error(`snapshot ${r.error?.code ?? "?"}: ${r.error?.message ?? "failed"}`);
      log(`daily: snapshot ${day} ${r.result.replayed ? "(already done)" : "done"} events=${r.result.events}`);
      const w = await gate.report(day);
      if (!w.ok || !w.result) throw new Error(`report ${w.error?.code ?? "?"}: ${w.error?.message ?? "failed"}`);
      log(`daily: report ${day} ${w.result.replayed ? "(already done)" : "done"} ${w.result.quiet ? "quiet" : `items=${(w.result.items as unknown[]).length}`}`);
      report.done.push({
        day,
        replayed: r.result.replayed === true && w.result.replayed === true,
        events: r.result.events,
        public_facts_established: r.result.public_facts_established,
        quiet: w.result.quiet === true,
      });
    } catch (e) {
      // Keep going: later days do not depend on this one, and this one stays pending for the next run.
      report.failed.push({ day, error: (e as Error).message });
      log(`daily: snapshot ${day} failed: ${(e as Error).message}`);
    }
  }
  return report;
}
