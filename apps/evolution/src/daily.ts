/**
 * The daily run (phase 3, 3-1 and 3-2): for every finished world day whose
 * jobs are not all completed, oldest first: the snapshot, the fixed-form
 * world report, then the newspaper (LLM draft for the newest day only, checked
 * by the Kernel, fixed form otherwise). Safe to run any number of times:
 * the world returns the first result of a completed day and writes nothing.
 * A failed day is logged and retried by the next run (it stays pending).
 */
import type { NewsDraft } from "./news.js";

/** Drafts the day's newspaper from its report; `latest` is true only for the newest day of the run. */
export type NewsEditor = (day: string, report: Record<string, unknown>, latest: boolean) => Promise<NewsDraft>;
const noEditor: NewsEditor = async () => ({ reason: "no editor" });
/** Drafts one scenario from the day's brief (4-5); `latest` as for the newspaper. */
export type ScenarioEditor = (day: string, brief: Record<string, unknown>, latest: boolean) => Promise<NewsDraft>;
const noScenarioEditor: ScenarioEditor = async () => ({ reason: "no editor" });
/** Writes the weekly ensemble story from the week's material (4-6); `latest` as for the newspaper. */
export type EnsembleWriter = (day: string, source: Record<string, unknown>, latest: boolean) => Promise<NewsDraft>;
const noEnsembleWriter: EnsembleWriter = async () => ({ reason: "no writer" });
/** Drafts the day's triage of new feature requests (6-6); `latest` as for the newspaper. */
export type TriageEditor = (day: string, source: Record<string, unknown>, latest: boolean) => Promise<NewsDraft>;
const noTriageEditor: TriageEditor = async () => ({ reason: "no editor" });

export interface RpcResult<T> {
  ok: boolean;
  result?: T;
  error?: { code: string; message: string };
}

export interface DailyGateApi {
  pendingDays(): Promise<RpcResult<string[]>>;
  snapshot(day: string): Promise<RpcResult<Record<string, unknown>>>;
  report(day: string): Promise<RpcResult<Record<string, unknown>>>;
  news(day: string, draft: NewsDraft): Promise<RpcResult<Record<string, unknown>>>;
  adventures(day: string): Promise<RpcResult<Record<string, unknown>>>;
  inventory(day: string): Promise<RpcResult<Record<string, unknown>>>;
  consequence(day: string): Promise<RpcResult<Record<string, unknown>>>;
  scenarioBrief(day: string): Promise<RpcResult<Record<string, unknown>>>;
  scenarioDraft(day: string, draft: NewsDraft): Promise<RpcResult<Record<string, unknown>>>;
  ensembleSource(day: string): Promise<RpcResult<Record<string, unknown>>>;
  ensemble(day: string, draft: NewsDraft): Promise<RpcResult<Record<string, unknown>>>;
  triageSource(day: string): Promise<RpcResult<Record<string, unknown>>>;
  triage(day: string, draft: NewsDraft): Promise<RpcResult<Record<string, unknown>>>;
}

export interface DailyRunReport {
  days: string[];
  done: Array<{ day: string; replayed: boolean; events: unknown; public_facts_established: unknown; quiet: boolean; news: string }>;
  failed: Array<{ day: string; error: string }>;
}

export async function runDaily(
  gate: DailyGateApi,
  log: (line: string) => void = console.log,
  editNews: NewsEditor = noEditor,
  editScenario: ScenarioEditor = noScenarioEditor,
  writeEnsemble: EnsembleWriter = noEnsembleWriter,
  editTriage: TriageEditor = noTriageEditor,
): Promise<DailyRunReport> {
  const report: DailyRunReport = { days: [], done: [], failed: [] };
  const pending = await gate.pendingDays();
  if (!pending.ok || !pending.result) {
    report.failed.push({ day: "*", error: pending.error?.message ?? "pendingDays failed" });
    log(`daily: could not list pending days: ${pending.error?.code ?? "?"}`);
    return report;
  }
  report.days = pending.result;
  const latest = pending.result.at(-1);
  for (const day of pending.result) {
    try {
      const r = await gate.snapshot(day);
      if (!r.ok || !r.result) throw new Error(`snapshot ${r.error?.code ?? "?"}: ${r.error?.message ?? "failed"}`);
      log(`daily: snapshot ${day} ${r.result.replayed ? "(already done)" : "done"} events=${r.result.events}`);
      const w = await gate.report(day);
      if (!w.ok || !w.result) throw new Error(`report ${w.error?.code ?? "?"}: ${w.error?.message ?? "failed"}`);
      log(`daily: report ${day} ${w.result.replayed ? "(already done)" : "done"} ${w.result.quiet ? "quiet" : `items=${(w.result.items as unknown[]).length}`}`);
      // The newspaper never blocks the day: a failed draft becomes a reason, and the Kernel stores the fixed form.
      let draft: NewsDraft;
      try {
        draft = await editNews(day, w.result, day === latest);
      } catch (e) {
        draft = { reason: `editor ${(e as Error).name}` };
      }
      const n = await gate.news(day, draft);
      if (!n.ok || !n.result) throw new Error(`news ${n.error?.code ?? "?"}: ${n.error?.message ?? "failed"}`);
      log(`daily: news ${day} ${n.result.replayed ? "(already done)" : "done"} ${n.result.source}${n.result.reason ? ` (${n.result.reason})` : ""}`);
      const a = await gate.adventures(day);
      if (!a.ok || !a.result) throw new Error(`adventures ${a.error?.code ?? "?"}: ${a.error?.message ?? "failed"}`);
      log(`daily: adventures ${day} ${a.result.replayed ? "(already done)" : "done"} ${Array.isArray(a.result.lines) ? a.result.lines.length : 0}`);
      const inv = await gate.inventory(day);
      if (!inv.ok || !inv.result) throw new Error(`inventory ${inv.error?.code ?? "?"}: ${inv.error?.message ?? "failed"}`);
      const below = Array.isArray(inv.result.below_target) ? inv.result.below_target.length : 0;
      log(`daily: inventory ${day} ${inv.result.replayed ? "(already done)" : "done"}${below ? ` below target in ${below} region(s)` : ""}`);
      const cq = await gate.consequence(day);
      if (!cq.ok || !cq.result) throw new Error(`consequence ${cq.error?.code ?? "?"}: ${cq.error?.message ?? "failed"}`);
      const vac = Array.isArray(cq.result.new_vacancies) ? cq.result.new_vacancies.length : 0;
      log(`daily: consequence ${day} ${cq.result.replayed ? "(already done)" : "done"}${vac ? ` ${vac} new vacant role(s)` : ""}`);
      // 4-5: the scenario draft never blocks the day either; a failed draft is stored as a reason.
      let sd: NewsDraft;
      const brief = await gate.scenarioBrief(day);
      if (!brief.ok || !brief.result) sd = { reason: `brief ${brief.error?.code ?? "failed"}` };
      else
        try {
          sd = await editScenario(day, brief.result, day === latest);
        } catch (e) {
          sd = { reason: `editor ${(e as Error).name}` };
        }
      const sc = await gate.scenarioDraft(day, sd);
      if (!sc.ok || !sc.result) throw new Error(`scenario draft ${sc.error?.code ?? "?"}: ${sc.error?.message ?? "failed"}`);
      log(`daily: scenario draft ${day} ${sc.result.replayed ? "(already done)" : "done"} ${sc.result.status}${sc.result.reason ? ` (${sc.result.reason})` : ""}`);
      // 4-6: the weekly ensemble story (Sundays); like the newspaper, it never blocks the day.
      let ed: NewsDraft;
      const src = await gate.ensembleSource(day);
      if (!src.ok || !src.result) ed = { reason: `source ${src.error?.code ?? "failed"}` };
      else
        try {
          ed = await writeEnsemble(day, src.result, day === latest);
        } catch (e) {
          ed = { reason: `writer ${(e as Error).name}` };
        }
      const en = await gate.ensemble(day, ed);
      if (!en.ok || !en.result) throw new Error(`ensemble ${en.error?.code ?? "?"}: ${en.error?.message ?? "failed"}`);
      if (en.result.status !== "not_due") log(`daily: ensemble ${day} ${en.result.replayed ? "(already done)" : "done"} ${en.result.status}${en.result.reason ? ` (${en.result.reason})` : ""}`);
      // 6-6: the triage draft of new feature requests; never blocks the day, never changes a request.
      let td: NewsDraft;
      const ts = await gate.triageSource(day);
      if (!ts.ok || !ts.result) td = { reason: `source ${ts.error?.code ?? "failed"}` };
      else
        try {
          td = await editTriage(day, ts.result, day === latest);
        } catch (e) {
          td = { reason: `editor ${(e as Error).name}` };
        }
      const tr = await gate.triage(day, td);
      if (!tr.ok || !tr.result) throw new Error(`triage ${tr.error?.code ?? "?"}: ${tr.error?.message ?? "failed"}`);
      if (tr.result.status !== "quiet") log(`daily: triage ${day} ${tr.result.replayed ? "(already done)" : "done"} ${tr.result.status}${tr.result.reason ? ` (${tr.result.reason})` : ""}`);
      report.done.push({
        day,
        news: String(n.result.source),
        replayed: r.result.replayed === true && w.result.replayed === true && n.result.replayed === true && a.result.replayed === true && inv.result.replayed === true && cq.result.replayed === true && sc.result.replayed === true && en.result.replayed === true && tr.result.replayed === true,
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
