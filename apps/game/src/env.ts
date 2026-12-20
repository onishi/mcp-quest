import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { RpcResult } from "./world-do.js";

/**
 * Runtime bindings. By design (R-LLM-03) there is no AI binding, no LLM API
 * key and no binding that can start the Evolution pipeline.
 */
export interface Env {
  WORLD: DurableObjectNamespace;
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  /** Name of the world instance; separates production / staging / development worlds. */
  WORLD_INSTANCE: string;
  /** Canonical public origin (e.g. https://quest.example.com). Falls back to the request origin. */
  PUBLIC_ORIGIN?: string;
  /** Bearer token for the internal admin API (not an LLM credential). */
  ADMIN_TOKEN?: string;
  /** Server-configured comma-separated internal account IDs exempt from adventure credits. */
  UNLIMITED_ADVENTURE_ACCOUNT_IDS?: string;
  /** Wagaya ID (upstream OIDC) issuer, e.g. https://auth.wagaya.org/api/auth. */
  WAGAYA_ISSUER?: string;
  /** Client ID of this gateway registered at Wagaya ID (public, set in vars). */
  WAGAYA_CLIENT_ID?: string;
  /** Client secret (Worker Secret only; never in git, logs or responses). */
  WAGAYA_CLIENT_SECRET?: string;
  /** Cloudflare Access team domain for the operator console, e.g. example.cloudflareaccess.com. */
  ACCESS_TEAM_DOMAIN?: string;
  /** Application Audience (AUD) tag of the Access application that protects /console. */
  ACCESS_AUD?: string;
}

export interface AuthProps {
  accountId: string;
}

type Obj = Record<string, any>;

/** Typed view of the World DO RPC surface (see world-do.ts). */
export interface WorldApi {
  tool(accountId: string, name: string, input: unknown): Promise<RpcResult<Obj>>;
  getOrCreateAccount(input: { issuer: string; subject: string }): Promise<RpcResult<{ account_id: string }>>;
  accountStatus(accountId: string): Promise<RpcResult<string | null>>;
  admin(op: string, args: Obj): Promise<RpcResult<unknown>>;
  publicSnapshot(): Promise<
    RpcResult<{
      world: { id: string; name: string; intro: string; day: string };
      stats: { accounts: number; completed_adventures: number };
      /** texts of public canon from the daily reports, newest first (no day, region or player) */
      events: string[];
    }>
  >;
  publicLore(): Promise<RpcResult<PublicLore>>;
  publicInventions(): Promise<RpcResult<PublicInventions>>;
  dailyPendingDays(): Promise<RpcResult<string[]>>;
  dailySnapshot(day: string): Promise<RpcResult<DailySnapshot>>;
  dailyReport(day: string): Promise<RpcResult<DailyReport>>;
  dailyNews(day: string, draft: NewsDraft): Promise<RpcResult<DailyNews>>;
  dailyAdventures(day: string): Promise<RpcResult<Record<string, unknown>>>;
  dailyInventory(day: string): Promise<RpcResult<Record<string, unknown>>>;
  dailyConsequence(day: string): Promise<RpcResult<Record<string, unknown>>>;
  /** 4-5: public material for the day's LLM scenario draft */
  dailyScenarioBrief(day: string): Promise<RpcResult<Record<string, unknown>>>;
  /** 4-5: check and store the day's LLM scenario draft (never registered) */
  dailyScenarioDraft(day: string, draft: NewsDraft): Promise<RpcResult<Record<string, unknown>>>;
  /** 4-6: the week's public material for the ensemble story */
  dailyEnsembleSource(day: string): Promise<RpcResult<Record<string, unknown>>>;
  /** 4-6: check and store the week's ensemble story */
  dailyEnsemble(day: string, draft: NewsDraft): Promise<RpcResult<Record<string, unknown>>>;
  dailyTriageSource(day: string): Promise<RpcResult<Record<string, unknown>>>;
  dailyTriage(day: string, draft: NewsDraft): Promise<RpcResult<Record<string, unknown>>>;
  /** Operator console only (behind Cloudflare Access): includes private and secret facts. */
  consoleSnapshot(): Promise<RpcResult<ConsoleSnapshot>>;
}

/** Result of one daily snapshot run (counts only; no event or fact content). */
export interface DailySnapshot {
  run_id: string;
  world_day: string;
  job: "snapshot";
  input: { from_seq: number | null; to_seq: number | null };
  events: number;
  public_events: number;
  public_facts_established: number;
  replayed: boolean;
}

/** The fixed-form world report of one day: public canon texts from the world definition only. */
export interface DailyReport {
  run_id: string;
  world_day: string;
  job: "report";
  /** public world name (reports written before 3-6 do not have it) */
  world_name?: string;
  quiet: boolean;
  items: Array<{ fact_id: string; text: string; replaced: string[]; source_event_ids: string[] }>;
  text: string;
  replayed: boolean;
}

/** What evolution hands in for the day's newspaper: an LLM draft, or nothing with the reason. */
export interface NewsDraft {
  text?: string | null;
  model?: string;
  used_tokens?: number;
  reason?: string;
}

/** The stored newspaper of one day: the accepted LLM draft or the fixed form. */
export interface DailyNews {
  run_id: string;
  world_day: string;
  job: "news";
  source: "llm" | "fixed";
  text: string;
  model: string | null;
  used_tokens: number | null;
  reason: string | null;
  replayed: boolean;
}

type Row = Record<string, string | number | null>;
export interface ConsoleSnapshot {
  world: { id: string; name: string; day: string; kernel_version: string };
  stats: Record<string, number>;
  scenarios: Row[];
  facts: Array<{ id: string; text: string; status: string; visibility: string; established_at: string; superseded_by?: string | null }>;
  episodes: Row[];
  events: Row[];
  accounts: Row[];
  feature_requests: Row[];
  /** phase 5, 5-4: grouped inquiries about what the world has not defined (player text) */
  inquiries: Array<{ region: string; kind: string; subject: string; count: number; players: number; last_day: string }>;
  daily_runs: Array<{ run_id: string; world_day: string; job: string; status: string; finished_at: string | null; result: string | null; error: string | null }>;
  /** 4-5: stored LLM scenario drafts and their check results, newest first */
  scenario_drafts: Array<Record<string, unknown>>;
  /** 4-6: weekly ensemble stories (Sundays), newest first */
  ensembles: Array<Record<string, unknown>>;
  triage_drafts: Array<Record<string, unknown>>;
  audit: Row[];
  plays: PlayTimeline[];
}

export interface PlayTimeline {
  episode_id: string;
  scenario_id: string;
  scenario_version: number;
  status: string;
  outcome: string | null;
  turn: number;
  started_at: string;
  completed_at: string | null;
  account_name: string | null;
  character_name: string | null;
  rating: number | null;
  /** player-written, untrusted */
  rating_comment: string | null;
  action_times: string[];
}

export function worldStub(env: Env): WorldApi {
  return env.WORLD.get(env.WORLD.idFromName(env.WORLD_INSTANCE || "dev")) as unknown as WorldApi;
}

/** Public encyclopedia (phase 5, 5-1): public text only. */
export interface PublicLoreEntry {
  id: string;
  title: string;
  region: string;
  region_name: string;
  summary: string;
  status: "known" | "unsolved" | "settled";
  answer?: string;
  later?: string;
}
export interface PublicInventions {
  world: { name: string };
  inventions: Array<{ world_day: string; kind: string; title: string; summary: string; players: number }>;
}
export interface PublicLore {
  world: { name: string };
  entries: PublicLoreEntry[];
}
