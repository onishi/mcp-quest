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
import { type Env, type NewsDraft, worldStub } from "./env.js";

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

  /** The anonymous adventure log of the day (3-4). */
  adventures(day: string) {
    if (typeof day !== "string" || day.length > 10) return { ok: false, error: { code: "INVALID_INPUT", message: "world day must be YYYY-MM-DD" } };
    return worldStub(this.env).dailyAdventures(day);
  }

  /** The scenario inventory of the day (4-1). */
  inventory(day: string) {
    if (typeof day !== "string" || day.length > 10) return { ok: false, error: { code: "INVALID_INPUT", message: "world day must be YYYY-MM-DD" } };
    return worldStub(this.env).dailyInventory(day);
  }

  /** The consequences of the day: vacant roles and adventures cut short (4-2). */
  consequence(day: string) {
    if (typeof day !== "string" || day.length > 10) return { ok: false, error: { code: "INVALID_INPUT", message: "world day must be YYYY-MM-DD" } };
    return worldStub(this.env).dailyConsequence(day);
  }

  /** Public material for the day's LLM scenario draft (4-5): places, public NPC profiles, public canon. */
  scenarioBrief(day: string) {
    if (typeof day !== "string" || day.length > 10) return { ok: false, error: { code: "INVALID_INPUT", message: "world day must be YYYY-MM-DD" } };
    return worldStub(this.env).dailyScenarioBrief(day);
  }

  /** The day's LLM scenario draft (4-5): the Kernel checks and stores it for the console; it is never registered. */
  scenarioDraft(day: string, draft: NewsDraft) {
    if (typeof day !== "string" || day.length > 10) return { ok: false, error: { code: "INVALID_INPUT", message: "world day must be YYYY-MM-DD" } };
    const d = draft && typeof draft === "object" ? draft : {};
    const clean: NewsDraft = {
      text: typeof d.text === "string" ? d.text.slice(0, 60_000) : null,
      model: typeof d.model === "string" ? d.model.slice(0, 64) : undefined,
      used_tokens: typeof d.used_tokens === "number" ? d.used_tokens : undefined,
      reason: typeof d.reason === "string" ? d.reason.slice(0, 120) : undefined,
    };
    return worldStub(this.env).dailyScenarioDraft(day, clean);
  }

  /** The week's public material for the ensemble story (4-6): canon texts and the anonymous adventure log. */
  ensembleSource(day: string) {
    if (typeof day !== "string" || day.length > 10) return { ok: false, error: { code: "INVALID_INPUT", message: "world day must be YYYY-MM-DD" } };
    return worldStub(this.env).dailyEnsembleSource(day);
  }

  /** The weekly ensemble story (4-6): the Kernel checks it like the newspaper and keeps it for the console. */
  ensemble(day: string, draft: NewsDraft) {
    if (typeof day !== "string" || day.length > 10) return { ok: false, error: { code: "INVALID_INPUT", message: "world day must be YYYY-MM-DD" } };
    const d = draft && typeof draft === "object" ? draft : {};
    const clean: NewsDraft = {
      text: typeof d.text === "string" ? d.text.slice(0, 8000) : null,
      model: typeof d.model === "string" ? d.model.slice(0, 64) : undefined,
      used_tokens: typeof d.used_tokens === "number" ? d.used_tokens : undefined,
      reason: typeof d.reason === "string" ? d.reason.slice(0, 120) : undefined,
    };
    return worldStub(this.env).dailyEnsemble(day, clean);
  }

  /** Material for the day's triage draft of feature requests (6-6): new requests (flattened player text), known ids, public names. */
  triageSource(day: string) {
    if (typeof day !== "string" || day.length > 10) return { ok: false, error: { code: "INVALID_INPUT", message: "world day must be YYYY-MM-DD" } };
    return worldStub(this.env).dailyTriageSource(day);
  }

  /** The day's triage draft (6-6): the Kernel keeps the items it can check, for the console; no request is changed. */
  triage(day: string, draft: NewsDraft) {
    if (typeof day !== "string" || day.length > 10) return { ok: false, error: { code: "INVALID_INPUT", message: "world day must be YYYY-MM-DD" } };
    const d = draft && typeof draft === "object" ? draft : {};
    const clean: NewsDraft = {
      text: typeof d.text === "string" ? d.text.slice(0, 20_000) : null,
      model: typeof d.model === "string" ? d.model.slice(0, 64) : undefined,
      used_tokens: typeof d.used_tokens === "number" ? d.used_tokens : undefined,
      reason: typeof d.reason === "string" ? d.reason.slice(0, 120) : undefined,
    };
    return worldStub(this.env).dailyTriage(day, clean);
  }

  /** The day's newspaper (3-6): the Kernel checks the draft and falls back to the fixed form. */
  news(day: string, draft: NewsDraft) {
    if (typeof day !== "string" || day.length > 10) return { ok: false, error: { code: "INVALID_INPUT", message: "world day must be YYYY-MM-DD" } };
    const d = draft && typeof draft === "object" ? draft : {};
    // Only plain fields of bounded size cross into the world.
    const clean: NewsDraft = {
      text: typeof d.text === "string" ? d.text.slice(0, 4000) : null,
      model: typeof d.model === "string" ? d.model.slice(0, 64) : undefined,
      used_tokens: typeof d.used_tokens === "number" ? d.used_tokens : undefined,
      reason: typeof d.reason === "string" ? d.reason.slice(0, 120) : undefined,
    };
    return worldStub(this.env).dailyNews(day, clean);
  }
}
