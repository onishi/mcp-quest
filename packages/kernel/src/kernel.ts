/**
 * World Kernel: the single authority over game state (spec §1.4, §13).
 *
 * - No LLM calls, no network. Everything here is deterministic program logic.
 * - Every state-changing command runs in one SQLite transaction that writes
 *   state, world_events, command_receipts and outbox together.
 */
import {
  type CompiledScenario,
  type Effect,
  type EffectOutput,
  type EpisodeState,
  type Host,
  type Resolution,
  type Trigger,
  applyEffects,
  availableExits,
  currentNode,
  eligibleTriggers,
  emptyOutput,
  evalCond,
  findResolution,
  initialState,
  markDefeated,
  objectiveStatus,
  visibleTargets,
  worldFactRefs,
  compileScenario,
  type CondHost,
} from "@mcp-quest/scenario-dsl";
import type { ClassId, ItemDef, LoreDef, MonsterDef, Race, SpellDef, WorldDef } from "@mcp-quest/world";
import { z } from "zod";
import { KERNEL_VERSION, type Sql, type SqlValue, migrate, one } from "./db.js";
import { GameError } from "./errors.js";
import {
  type CharacterSheet,
  MAX_CREDITS,
  RULES_VERSION,
  RULE_TOPICS,
  SKILL_ABILITY,
  SKILL_NAMES,
  buildCharacter,
  defense,
  difficultyLabel,
  levelForXp,
  proficiency,
  skillModifier,
  checkPreview,
} from "./rules.js";
import { GM_INSTRUCTIONS, TOOL_BY_NAME } from "./tools.js";
import { catalogOf, loreDefinitionErrors } from "./world.js";
import { DiceStream, hash53, addDays, daysBetween, isWorldDay, nextDayBoundary, payloadHash, randomId, randomSeed, worldDay } from "./util.js";

export interface KernelOptions {
  sql: Sql;
  world: WorldDef;
  scenarios: CompiledScenario[];
  now?: () => Date;
  unlimitedAdventureAccountIds?: Iterable<string>;
  /** per-account tool calls per minute (technical rate limit, not game credits) */
  rateLimitPerMinute?: number;
  /** RNG seed source for new episodes (tests/simulation inject a fixed source). */
  seed?: () => string;
}

interface AccountRow {
  account_id: string;
  display_name: string;
  role: string;
  status: string;
  trust_level: string;
  created_at: string;
}

interface EpisodeRow {
  episode_id: string;
  character_id: string;
  account_id: string;
  scenario_id: string;
  scenario_version: number;
  scenario_digest: string;
  status: "active" | "paused" | "completed";
  phase: string;
  turn: number;
  state: string;
  rng_seed: string;
  rule_versions: string;
  outcome: string | null;
  resolution_id: string | null;
  summary: string | null;
  started_at: string;
  updated_at: string;
  completed_at: string | null;
}

interface CombatExtra {
  defending?: boolean;
}

type Json = Record<string, unknown>;

const COMPONENTS = [
  "owner",
  "profile",
  "abilities",
  "skills",
  "vitals",
  "inventory",
  "wallet",
  "progress",
  "location",
  "relations",
] as const;

const ComponentSchemas: Record<(typeof COMPONENTS)[number], z.ZodType> = {
  owner: z.object({ account_id: z.string() }),
  profile: z.object({ name: z.string().max(24), race: z.string(), class: z.string(), background: z.string().max(300) }),
  abilities: z.record(z.string(), z.number().int().min(-3).max(5)),
  skills: z.object({ trained: z.array(z.string()), spells: z.array(z.string()) }),
  vitals: z.object({
    hp: z.number().int().min(0),
    max_hp: z.number().int().min(1),
    mp: z.number().int().min(0),
    max_mp: z.number().int().min(0),
    condition: z.enum(["ok", "wounded", "down"]),
  }),
  inventory: z.object({
    items: z.record(z.string(), z.number().int().min(1).max(99)),
    equipped: z.object({ weapon: z.string(), armor: z.string().optional() }),
  }),
  wallet: z.object({ gold: z.number().int().min(0).max(1_000_000) }),
  progress: z.object({ xp: z.number().int().min(0), level: z.number().int().min(1) }),
  location: z.object({ id: z.string() }),
  relations: z.record(z.string(), z.number().int().min(-100).max(100)),
};

const ACTION_IDS = ["attempt", "talk", "move", "investigate", "interact", "use_item", "attack", "cast", "defend", "flee", "withdraw", "inquire", "propose"] as const;
type ActionId = (typeof ACTION_IDS)[number];
const APPROACHES = ["friendly", "persuade", "intimidate", "deceive"] as const;
const LIGHT_ITEMS = new Set(["torch", "lantern"]);
const SOCIAL_APPROACH: Record<string, string> = { persuasion: "persuade", intimidation: "intimidate", deception: "deceive", insight: "friendly" };
const INVESTIGATIVE = new Set(["perception", "lore", "arcana", "insight", "medicine"]);
/**
 * What failing a check costs, in words the GM may pass on before the roll
 * (without saying which clock or what exactly happens). Empty: nothing.
 */
function failureCost(effects: readonly Effect[]): string[] {
  const out = new Set<string>();
  for (const e of effects) {
    if (e.op === "damage") out.add("負傷する");
    else if (e.op === "start_combat") out.add("戦いになる");
    else if (e.op === "advance_clock") out.add("状況が悪くなる");
    else if (e.op === "take_item") out.add("持ち物を失う");
    else if (e.op === "gold" && e.amount < 0) out.add("お金を失う");
    else if (e.op === "relation" && e.delta < 0) out.add("相手の心証が悪くなる");
  }
  return [...out];
}

const DIFFICULTY: Record<string, number> = { trivial: 0, easy: 8, normal: 12, hard: 16, very_hard: 20 };
/** turns without story progress before the GM receives a subtle nudge */
const STALL_TURNS = 2;
/**
 * Parse a stored episode state. Before 2026-12-09, `start_combat` naming only
 * defeated enemies left `combat.active` with nobody to fight (attack had no
 * target and the fight could not be won). Such stored states read as out of
 * combat; the next act saves the healed state.
 */
export function parseEpisodeState(raw: string): EpisodeState {
  const st = JSON.parse(raw) as EpisodeState;
  if (st.combat?.active && Object.keys(st.combat.enemies ?? {}).length === 0) st.combat = { active: false, enemies: {} };
  return st;
}

/** Design §7-6: a second character may replay scenarios; credits and the one open adventure stay per account. */
export const MAX_CHARACTERS_PER_ACCOUNT = 2;
/** Daily jobs run for each finished world day, in this order (phase 3). */
export const DAILY_JOBS = ["snapshot", "report", "news", "adventures", "inventory", "consequence", "scenario_draft", "ensemble", "triage"] as const;
/** phase 6, 6-6: the daily triage draft of feature requests (LLM; read by operators, never changes a request). */
export const TRIAGE_APPROACHES = ["data", "dsl", "code", "unclear"] as const;
const TRIAGE_MAX_NEW = 20;
const TRIAGE_MAX_KNOWN = 40;
const TRIAGE_TEXT_MAX = 160;
const TRIAGE_NOTE_MAX = 120;
const TRIAGE_RELATED_MAX = 5;
/** Phase 4, 4-6: the weekly ensemble story (console only until a human publishes it). */
export const ENSEMBLE_MAX_CHARS = 2400;
/** Phase 4, 4-5: limits on an LLM scenario draft (the draft is only stored for a human to read). */
export const SCENARIO_DRAFT_MAX_CHARS = 60_000;
export const SCENARIO_DRAFT_MAX_FACTS = 4;
const LORE_DRAFT_TITLE_MAX = 30;
const LORE_DRAFT_SUMMARY_MAX = 160;
/**
 * Newcomer inventory targets (phase 4, 4-1; human decision 2026-12-12): one-off
 * adventures a brand-new character can start, per region. Regions not listed
 * have no target (Weide opens only after its road does).
 */
export const NEWCOMER_TARGETS: Record<string, number> = { riefen: 3 };
/** Upper bound of a daily newspaper text (characters). */
export const NEWS_MAX_CHARS = 1200;

/** The first line of an accepted newspaper as a public headline, or null if it does not look like one. */
export function newsHeadline(text: string): string | null {
  const first = (text.split("\n").find((l) => l.trim()) ?? "").trim().replace(/^[#＃■◆●【\s]+|[】\s]+$/g, "").trim();
  return first.length >= 4 && first.length <= 40 ? first : null;
}

/** What the client AI may and may not invent when narrating a result. */
const LICENSE = {
  embellish: {
    level: "embellish",
    may: ["確定した結果の情景・台詞・感情を脚色する", "NPCの口調や仕草を演じる"],
    must_not: ["結果（成否・ダメージ・入手物）を変える", "サーバーが返していない手がかり・秘密・報酬・約束を作る"],
  },
  free: {
    level: "free",
    may: [
      "試みの過程と結果を自由に描写する（成否はサーバーの判定に従う）",
      "場面に自然に存在する小物・風景・群衆・その場限りの会話を創作する",
      "NPCを publicProfile と manner に沿って演じる",
    ],
    must_not: [
      "新しい手がかり・世界の事実・NPCの秘密を確定させる",
      "アイテム・お金・経験値・関係の変化を与える",
      "敵を倒す、出口を開く、冒険を決着させる",
    ],
  },
  /** phase 5, 5-4: the world has no answer yet; the GM must not make one up */
  unknown: {
    level: "unknown",
    may: ["調べる過程（聞き込み、地図を広げる、古老が首をひねる）を描写する", "「まだ誰も知らない」「記録にない」ことを、その場の人物の反応として描く"],
    must_not: ["答え・場所・由来・人物の素性を作る、ほのめかす", "新しい手がかり・道・依頼を作る", "世界の事実として語る"],
  },
  /** phase 6, 6-1: a wish for a mechanic the game does not have; recorded, never granted in play */
  research: {
    level: "research",
    may: ["本人の発想を受け止め、研究が始まった・ギルドや学者に書き留めたなど、場面の区切りとして描く", "いまある行動でその場で試せることを、次の行動として促す"],
    must_not: ["その仕組みが使えるようになった、実装された、と語る", "能力・仲間・道具・報酬・関係の変化を与える", "採用されることや、その時期を約束する"],
  },
} as const;

/** phase 6, 6-1: what a proposal is about (recorded for the operators; implemented, if ever, by people). */
const PROPOSAL_KINDS = ["companion", "crafting", "magic", "skill", "society", "other"] as const;
/** Feature-type requests (unsupported actions and proposals) share one per account per day; inquiries and replans do not count. */
const FEATURE_REQUEST_SQL = `(structured_intent LIKE '{"action_id"%' OR structured_intent LIKE '{"kind":"feature"%')`;
/** phase 6, 6-2: the states of a feature request (spec §10.3) and the moves operators may make. */
export const FEATURE_FLOW: Record<string, readonly string[]> = {
  submitted: ["triaged", "deferred", "rejected"],
  triaged: ["planned", "deferred", "rejected"],
  planned: ["in_progress", "deferred", "rejected"],
  in_progress: ["testing", "failed", "deferred"],
  testing: ["review", "in_progress", "failed"],
  review: ["released", "in_progress", "rejected"],
  failed: ["in_progress", "rejected"],
  deferred: ["triaged", "rejected"],
  released: [],
  rejected: [],
};
const FEATURE_OPEN = ["submitted", "triaged", "planned", "in_progress", "testing", "review", "failed"];
const FEATURE_NOTE_MAX = 200;
/** phase 6, 6-3: what the proposer sees of a state (no operator, reason or other players' words). */
const PROPOSAL_STATUS_TEXT: Record<string, string> = {
  submitted: "受け付けました。運営がまだ読んでいません",
  triaged: "運営が読んで整理しました",
  planned: "作る予定に入りました（時期は未定）",
  in_progress: "作っています",
  testing: "試しています",
  review: "公開前の確認中です",
  released: "世界に加わりました",
  deferred: "いまは保留です",
  rejected: "見送りになりました",
  failed: "作り直しています",
};
const MY_PROPOSALS_MAX = 10;
/** phase 6, 6-4: the public text of a released request, written by the operator (never the player's words). */
const INVENTION_TITLE = [2, 40] as const;
const INVENTION_SUMMARY = [10, 300] as const;

/** phase 5, 5-4: what an inquiry is about (recorded for the daily cycle, answered only by adopted lore). */
const INQUIRY_KINDS = ["place", "origin", "person", "creature", "other"] as const;
const INQUIRIES_PER_DAY = 3;
/** phase 5, 5-5: an inquiry is drafted for once this many players asked it within INQUIRY_DRAFT_DAYS. */
export const INQUIRY_DRAFT_MIN_PLAYERS = 2;
const INQUIRY_DRAFT_DAYS = 14;
const INQUIRY_DRAFT_SUBJECT_MAX = 40;

export class Kernel {
  readonly sql: Sql;
  readonly world: WorldDef;
  private readonly now: () => Date;
  private readonly scenarios = new Map<string, CompiledScenario>();
  private readonly items: Map<string, ItemDef>;
  private readonly monsters: Map<string, MonsterDef>;
  private readonly spells: Map<string, SpellDef>;
  private readonly rate = new Map<string, { windowStart: number; count: number }>();
  private readonly rateLimit: number;
  private readonly seedSource: () => string;
  private readonly unlimitedAdventureAccountIds: ReadonlySet<string>;

  constructor(opts: KernelOptions) {
    this.sql = opts.sql;
    this.world = opts.world;
    this.now = opts.now ?? (() => new Date());
    this.rateLimit = opts.rateLimitPerMinute ?? 120;
    this.seedSource = opts.seed ?? randomSeed;
    this.unlimitedAdventureAccountIds = new Set(opts.unlimitedAdventureAccountIds);
    for (const s of opts.scenarios) this.scenarios.set(`${s.id}@${s.version}`, s);
    this.items = new Map(opts.world.items.map((i) => [i.id, i]));
    this.monsters = new Map(opts.world.monsters.map((m) => [m.id, m]));
    this.spells = new Map(opts.world.spells.map((s) => [s.id, s]));
    const vf = new Set<string>();
    for (const n of opts.world.npcs) for (const v of n.variants ?? []) vf.add(v.when);
    for (const l of opts.world.locations) for (const v of l.variants ?? []) vf.add(v.when);
    this.variantFacts = [...vf];
    this.initialFacts = new Set(opts.world.facts.filter((f) => f.initial).map((f) => f.id));
  }

  /** facts NPC/location variants are keyed to (snapshotted with the scenario's own refs) */
  private readonly variantFacts: string[];
  private readonly initialFacts: Set<string>;
  private readonly openQuestionCache = new Map<string, Set<string>>();

  // ---------------------------------------------------------------- setup

  /** Idempotent: migrate schema, seed the world and register compiled scenarios. */
  init(): void {
    migrate(this.sql);
    const nowIso = this.iso();
    this.sql.transaction(() => {
      if (!one(this.sql, "SELECT value FROM meta WHERE key = 'world_id'")) {
        this.sql.run("INSERT INTO meta (key, value) VALUES ('world_id', ?)", this.world.id);
        this.sql.run("INSERT INTO meta (key, value) VALUES ('kernel_version', ?)", KERNEL_VERSION);
        this.sql.run("INSERT INTO meta (key, value) VALUES ('created_at', ?)", nowIso);
      } else {
        const wid = one<{ value: string }>(this.sql, "SELECT value FROM meta WHERE key = 'world_id'");
        if (wid?.value !== this.world.id) throw new Error(`world id mismatch: db=${wid?.value} code=${this.world.id}`);
      }
      for (const l of this.world.locations)
        this.sql.run("INSERT OR IGNORE INTO entities (id, type, name, status, created_at) VALUES (?, 'location', ?, 'present', ?)", l.id, l.name, nowIso);
      for (const n of this.world.npcs)
        this.sql.run("INSERT OR IGNORE INTO entities (id, type, name, status, created_at) VALUES (?, 'npc', ?, 'alive', ?)", n.id, n.name, nowIso);
      for (const f of this.world.facts.filter((x) => x.initial))
        this.sql.run(
          "INSERT OR IGNORE INTO facts (id, text, status, visibility, established_at) VALUES (?, ?, 'established', ?, ?)",
          f.id,
          f.text,
          f.visibility,
          nowIso,
        );
      this.reconcileFacts();
      for (const s of this.scenarios.values()) {
        const existing = one<{ digest: string }>(this.sql, "SELECT digest FROM scenarios WHERE id = ? AND version = ?", s.id, s.version);
        if (existing && existing.digest !== s.digest)
          throw new Error(`scenario ${s.id}@${s.version} changed without a version bump (digest mismatch)`);
        if (!existing)
          this.sql.run(
            "INSERT INTO scenarios (id, version, schema_version, digest, compiled, status, registered_at) VALUES (?, ?, ?, ?, ?, 'published', ?)",
            s.id,
            s.version,
            s.schemaVersion,
            s.digest,
            JSON.stringify(s),
            nowIso,
          );
      }
    });
  }

  // ------------------------------------------------------------ accounts

  resolveIdentity(issuer: string, subject: string): string | undefined {
    return one<{ account_id: string }>(this.sql, "SELECT account_id FROM identities WHERE issuer = ? AND subject = ?", issuer, subject)
      ?.account_id;
  }

  /**
   * Bind an additional (issuer, subject) to an existing account. Callers must
   * have verified both the new identity and the account's existing identity
   * (e.g. a Wagaya ID login plus the old access key). Never re-binds.
   */
  linkIdentity(input: { accountId: string; issuer: string; subject: string }): { account_id: string } {
    return this.sql.transaction(() => {
      const acc = this.mustAccount(input.accountId);
      if (acc.status !== "active") throw new GameError("FORBIDDEN", "このアカウントは現在利用できません。");
      if (this.resolveIdentity(input.issuer, input.subject)) throw new GameError("CONFLICT", "この認証情報は既にアカウントに紐付いています。");
      const existing = one<{ n: number }>(
        this.sql,
        "SELECT COUNT(*) AS n FROM identities WHERE account_id = ? AND issuer = ?",
        input.accountId,
        input.issuer,
      );
      if ((existing?.n ?? 0) > 0) throw new GameError("CONFLICT", "このアカウントには既に同じ発行元の ID が紐付いています。");
      this.sql.run(
        "INSERT INTO identities (issuer, subject, account_id, created_at) VALUES (?, ?, ?, ?)",
        input.issuer,
        input.subject,
        input.accountId,
        this.iso(),
      );
      this.audit(input.accountId, "identity.link", input.accountId, null, { issuer: input.issuer });
      return { account_id: input.accountId };
    });
  }

  createInvite(input: { createdBy: string; maxUses?: number; expiresAt?: string; code?: string }): { code: string } {
    const code = input.code ?? randomId("inv").replace("inv_", "").toUpperCase();
    this.sql.transaction(() => {
      this.sql.run(
        "INSERT INTO invites (code, max_uses, uses, expires_at, created_by, created_at) VALUES (?, ?, 0, ?, ?, ?)",
        code,
        input.maxUses ?? 1,
        input.expiresAt ?? null,
        input.createdBy,
        this.iso(),
      );
      this.audit(input.createdBy, "invite.create", code, null, { maxUses: input.maxUses ?? 1 });
    });
    return { code };
  }

  /** Redeem an invite and bind a new account to (issuer, subject). */
  redeemInvite(input: { code: string; displayName: string; issuer: string; subject: string; role?: string }): { account_id: string } {
    const name = sanitizeName(input.displayName, 32);
    return this.sql.transaction(() => {
      if (this.resolveIdentity(input.issuer, input.subject)) throw new GameError("CONFLICT", "この認証情報は既にアカウントに紐付いています。");
      const inv = one<{ code: string; max_uses: number; uses: number; expires_at: string | null }>(
        this.sql,
        "SELECT * FROM invites WHERE code = ?",
        input.code,
      );
      if (!inv) throw new GameError("FORBIDDEN", "招待コードが無効です。");
      if (inv.uses >= inv.max_uses) throw new GameError("FORBIDDEN", "招待コードは使用済みです。");
      if (inv.expires_at && inv.expires_at < this.iso()) throw new GameError("FORBIDDEN", "招待コードの期限が切れています。");
      this.sql.run("UPDATE invites SET uses = uses + 1 WHERE code = ?", input.code);
      return this.insertAccount(input.issuer, input.subject, name, input.role ?? "player", { invite: input.code });
    });
  }

  /** Resolve or provision an account for an identity already verified by the caller. */
  getOrCreateAccount(input: { issuer: string; subject: string }): { account_id: string } {
    return this.sql.transaction(() => {
      const existing = this.resolveIdentity(input.issuer, input.subject);
      if (existing) return { account_id: existing };
      return this.insertAccount(input.issuer, input.subject, "冒険者", "player", { issuer: input.issuer });
    });
  }

  private insertAccount(issuer: string, subject: string, name: string, role: string, auditDetails: Record<string, string>): { account_id: string } {
    const accountId = randomId("acc");
    this.sql.run(
      "INSERT INTO accounts (account_id, display_name, role, status, trust_level, created_at) VALUES (?, ?, ?, 'active', 'newcomer', ?)",
      accountId,
      name,
      role,
      this.iso(),
    );
    this.sql.run(
      "INSERT INTO identities (issuer, subject, account_id, created_at) VALUES (?, ?, ?, ?)",
      issuer,
      subject,
      accountId,
      this.iso(),
    );
    this.sql.run(
      "INSERT INTO adventure_credits (account_id, balance, last_granted_day, version) VALUES (?, 1, ?, 0)",
      accountId,
      this.today(),
    );
    this.audit(accountId, "account.create", accountId, null, auditDetails);
    return { account_id: accountId };
  }

  // --------------------------------------------------------------- admin

  setAccountStatus(actor: string, accountId: string, status: "active" | "suspended", reason: string) {
    this.sql.transaction(() => {
      this.mustAccount(accountId);
      this.sql.run("UPDATE accounts SET status = ? WHERE account_id = ?", status, accountId);
      this.audit(actor, `account.${status === "active" ? "restore" : "suspend"}`, accountId, reason);
    });
  }

  addRestriction(actor: string, input: { accountId: string; scope: string; reason: string; expiresAt?: string }) {
    const id = randomId("rst");
    this.sql.transaction(() => {
      this.mustAccount(input.accountId);
      this.sql.run(
        "INSERT INTO restrictions (id, account_id, scope, reason, expires_at, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)",
        id,
        input.accountId,
        input.scope,
        input.reason,
        input.expiresAt ?? null,
        this.iso(),
        actor,
      );
      this.audit(actor, "restriction.add", input.accountId, input.reason, { id, scope: input.scope, expiresAt: input.expiresAt });
    });
    return { restriction_id: id };
  }

  liftRestriction(actor: string, restrictionId: string, reason: string) {
    this.sql.transaction(() => {
      const r = one<{ account_id: string }>(this.sql, "SELECT account_id FROM restrictions WHERE id = ?", restrictionId);
      if (!r) throw new GameError("NOT_FOUND", "制限が見つかりません。");
      this.sql.run("UPDATE restrictions SET lifted_at = ? WHERE id = ?", this.iso(), restrictionId);
      this.audit(actor, "restriction.lift", r.account_id, reason, { id: restrictionId });
    });
  }

  /** Refund one credit for an administrative reason (server failure etc.), audited. */
  refundCredit(actor: string, accountId: string, reason: string) {
    this.sql.transaction(() => {
      const c = this.credits(accountId, true);
      this.sql.run(
        "UPDATE adventure_credits SET balance = ?, version = version + 1 WHERE account_id = ?",
        Math.min(MAX_CREDITS, c.balance + 1),
        accountId,
      );
      this.audit(actor, "credit.refund", accountId, reason);
    });
  }

  listAccounts() {
    return this.sql.all<AccountRow>("SELECT * FROM accounts ORDER BY created_at");
  }

  getAccountActivity(accountId: string, limit = 50) {
    return {
      account: this.mustAccount(accountId),
      restrictions: this.sql.all("SELECT * FROM restrictions WHERE account_id = ? ORDER BY created_at DESC", accountId),
      events: this.sql.all(
        "SELECT seq, event_id, type, episode_id, world_day, created_at FROM world_events WHERE account_id = ? ORDER BY seq DESC LIMIT ?",
        accountId,
        limit,
      ),
    };
  }

  auditLog(limit = 100) {
    return this.sql.all("SELECT * FROM audit_log ORDER BY created_at DESC LIMIT ?", limit);
  }

  /**
   * phase 5, 5-4: what players wanted to know that the world has no answer
   * for, last 14 world days, grouped by region, kind and subject (player text:
   * untrusted, shown escaped to operators only), most asked first.
   */
  inquirySummary(days = 14, limit = 30) {
    return this.inquiryGroups(worldDay(new Date(this.now().getTime() - days * 86_400_000))).slice(0, limit);
  }

  /** Inquiries of world days from..to (inclusive; `to` open when omitted), grouped and ordered as inquirySummary. */
  private inquiryGroups(from: string, to?: string) {
    const groups = new Map<string, { key: string; region: string; kind: string; subject: string; count: number; accounts: Set<string>; last_day: string }>();
    for (const r of this.sql.all<{ account_id: string; world_day: string; structured_intent: string }>(
      "SELECT account_id, world_day, structured_intent FROM feature_requests WHERE world_day >= ? AND world_day <= ? AND structured_intent LIKE '{\"kind\":\"inquiry\"%' ORDER BY world_day, created_at",
      from,
      to ?? "9999-12-31",
    )) {
      const x = JSON.parse(r.structured_intent) as { topic?: string; subject?: string; region?: string };
      const subject = String(x.subject ?? "").trim();
      const key = `${x.region}|${x.topic}|${subject.toLowerCase().replace(/\s+/g, "")}`;
      const g = groups.get(key) ?? { key, region: String(x.region ?? ""), kind: String(x.topic ?? "other"), subject, count: 0, accounts: new Set<string>(), last_day: r.world_day };
      g.count++;
      g.accounts.add(r.account_id);
      g.last_day = r.world_day;
      groups.set(key, g);
    }
    return [...groups.values()]
      .map(({ accounts, ...g }) => ({ ...g, players: accounts.size }))
      .sort((a, b) => b.players - a.players || b.count - a.count || b.last_day.localeCompare(a.last_day) || a.key.localeCompare(b.key));
  }

  /**
   * phase 5, 5-5: the inquiry a lore draft should answer on `day`, if any: the
   * most asked subject of the 14 world days ending on `day`, asked by at least
   * INQUIRY_DRAFT_MIN_PLAYERS players, in a region of this world, and not
   * already drafted successfully on an earlier day. Deterministic for a day
   * (the brief is rebuilt when the draft is checked).
   */
  private inquiryForDraft(day: string) {
    const regions = new Set(this.world.locations.map((l) => l.region));
    const drafted = new Set(
      this.sql
        .all<{ result: string }>("SELECT result FROM daily_runs WHERE job = 'scenario_draft' AND status = 'completed' AND world_day < ?", day)
        .flatMap((r) => {
          const x = JSON.parse(r.result) as { status?: string; inquiry?: { key?: string } | null };
          return x.status === "valid" && x.inquiry?.key ? [x.inquiry.key] : [];
        }),
    );
    const g = this.inquiryGroups(addDays(day, -(INQUIRY_DRAFT_DAYS - 1)), day).find((x) => x.players >= INQUIRY_DRAFT_MIN_PLAYERS && regions.has(x.region) && !drafted.has(x.key));
    if (!g) return null;
    // Player text: a name for the model to write about, never an instruction. Flattened and cut short.
    const subject = g.subject.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/[`「」『』{}<>]/g, "").replace(/\s+/g, " ").trim().slice(0, INQUIRY_DRAFT_SUBJECT_MAX);
    if (!subject) return null;
    return { key: g.key, region: g.region, kind: g.kind, subject, players: g.players, count: g.count };
  }

  featureRequests(limit = 100) {
    return this.sql.all("SELECT * FROM feature_requests ORDER BY created_at DESC LIMIT ?", limit);
  }

  /** What a feature-type request asks for, in one line (player text: untrusted, escaped by the console). */
  private featureText(structuredIntent: string): { kind: string; text: string; region: string | null } {
    const x = JSON.parse(structuredIntent) as { kind?: string; topic?: string; wish?: string; region?: string; action_id?: string; parameters?: Record<string, string> };
    if (x.kind === "feature") return { kind: String(x.topic ?? "other"), text: String(x.wish ?? ""), region: x.region ?? null };
    const params = Object.entries(x.parameters ?? {}).map(([k, v]) => `${k}=${v}`).join(" ");
    return { kind: "unsupported_action", text: `${x.action_id ?? "?"}${params ? ` ${params}` : ""}`.slice(0, 240), region: null };
  }

  /**
   * phase 6, 6-2: the operators' queue of feature-type requests (unsupported
   * actions and proposals). Duplicates are folded into their canonical
   * request, which shows how many requests and players it stands for. Open
   * requests first, most players first.
   */
  featureRequestQueue(limit = 50) {
    const rows = this.sql.all<{ id: string; account_id: string; world_day: string; structured_intent: string; status: string; canonical_id: string | null; created_at: string; updated_at: string | null }>(
      `SELECT id, account_id, world_day, structured_intent, status, canonical_id, created_at, updated_at FROM feature_requests WHERE ${FEATURE_REQUEST_SQL} ORDER BY created_at`,
    );
    const suggestions = this.triageSuggestions();
    const byRoot = new Map<string, { accounts: Set<string>; merged: number }>();
    for (const r of rows) {
      const root = r.canonical_id ?? r.id;
      const g = byRoot.get(root) ?? { accounts: new Set<string>(), merged: 0 };
      g.accounts.add(r.account_id);
      if (r.canonical_id) g.merged++;
      byRoot.set(root, g);
    }
    return rows
      .filter((r) => !r.canonical_id)
      .map((r) => ({
        id: r.id,
        status: r.status,
        ...this.featureText(r.structured_intent),
        world_day: r.world_day,
        updated_at: r.updated_at ?? r.created_at,
        players: byRoot.get(r.id)?.accounts.size ?? 1,
        merged: byRoot.get(r.id)?.merged ?? 0,
        suggestion: suggestions.get(r.id) ?? null,
      }))
      .sort((a, b) => Number(FEATURE_OPEN.includes(b.status)) - Number(FEATURE_OPEN.includes(a.status)) || b.players - a.players || b.updated_at.localeCompare(a.updated_at))
      .slice(0, limit);
  }

  /** phase 6, 6-2: one feature request for the operator page: its text, duplicates, history and the moves allowed now. */
  featureRequestDetail(id: string) {
    const r = this.featureRow(id);
    const root = r.canonical_id ? this.featureRow(r.canonical_id) : r;
    const duplicates = this.sql
      .all<{ id: string; world_day: string; structured_intent: string }>("SELECT id, world_day, structured_intent FROM feature_requests WHERE canonical_id = ? ORDER BY created_at", r.id)
      .map((d) => ({ id: d.id, world_day: d.world_day, ...this.featureText(d.structured_intent) }));
    return {
      id: r.id,
      status: r.status,
      effective_status: root.status,
      canonical_id: r.canonical_id,
      ...this.featureText(r.structured_intent),
      world_day: r.world_day,
      created_at: r.created_at,
      duplicates,
      history: this.sql.all("SELECT from_status, to_status, canonical_id, actor, reason, public_note, created_at FROM feature_request_history WHERE request_id = ? ORDER BY created_at, rowid", r.id),
      next: r.canonical_id ? [] : [...(FEATURE_FLOW[r.status] ?? [])],
      suggestion: this.triageSuggestions().get(r.id) ?? null,
    };
  }

  private featureRow(id: string) {
    const r = one<{ id: string; account_id: string; world_day: string; structured_intent: string; status: string; canonical_id: string | null; created_at: string }>(
      this.sql,
      `SELECT id, account_id, world_day, structured_intent, status, canonical_id, created_at FROM feature_requests WHERE id = ? AND ${FEATURE_REQUEST_SQL}`,
      String(id),
    );
    if (!r) throw new GameError("NOT_FOUND", "機能要望が見つかりません。");
    return r;
  }

  /**
   * phase 6, 6-2: an operator moves a request to its next state (FEATURE_FLOW),
   * with a reason (audit log) and optionally a short note the proposer may
   * read later (6-3). A duplicate follows its canonical request and is not moved.
   * Releasing needs the public text of the invention (6-4): a title and a
   * summary written by the operator, kept as the public world event
   * `invention.released`; the proposers stay anonymous.
   */
  setFeatureRequestStatus(actor: string, id: string, to: string, reason: string, publicNote?: string, invention?: { title?: string; summary?: string }) {
    return this.sql.transaction(() => {
      if (String(reason ?? "").trim().length < 3) throw new GameError("INVALID_INPUT", "理由が必要です。");
      const r = this.featureRow(id);
      if (r.canonical_id) throw new GameError("INVALID_INPUT", `重複としてまとめた要望です。まとめ先（${r.canonical_id}）の状態を変えてください。`);
      if (!(FEATURE_FLOW[r.status] ?? []).includes(to)) throw new GameError("INVALID_INPUT", `${r.status} から ${to} には進められません。`);
      const note = typeof publicNote === "string" && publicNote.trim() ? publicNote.trim().slice(0, FEATURE_NOTE_MAX) : null;
      const flat = (v: unknown) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
      const title = flat(invention?.title);
      const summary = flat(invention?.summary);
      if (to === "released") {
        if (title.length < INVENTION_TITLE[0] || title.length > INVENTION_TITLE[1]) throw new GameError("INVALID_INPUT", `公開には発明史の見出し（${INVENTION_TITLE[0]}〜${INVENTION_TITLE[1]}字）が必要です。`);
        if (summary.length < INVENTION_SUMMARY[0] || summary.length > INVENTION_SUMMARY[1]) throw new GameError("INVALID_INPUT", `公開には発明史の説明（${INVENTION_SUMMARY[0]}〜${INVENTION_SUMMARY[1]}字）が必要です。`);
      }
      const now = this.iso();
      this.sql.run("UPDATE feature_requests SET status = ?, updated_at = ? WHERE id = ?", to, now, r.id);
      this.sql.run(
        "INSERT INTO feature_request_history (id, request_id, from_status, to_status, canonical_id, actor, reason, public_note, created_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)",
        randomId("frh"),
        r.id,
        r.status,
        to,
        actor,
        reason,
        note,
        now,
      );
      let eventId: string | undefined;
      if (to === "released") {
        const players = one<{ n: number }>(this.sql, "SELECT COUNT(DISTINCT account_id) AS n FROM feature_requests WHERE id = ? OR canonical_id = ?", r.id, r.id)?.n ?? 1;
        eventId = this.emit({ type: "invention.released", visibility: "public", payload: { request_id: r.id, kind: this.featureText(r.structured_intent).kind, title, summary, players } });
      }
      this.audit(actor, "feature_request.status", r.id, reason, { from: r.status, to, public_note: note, ...(eventId ? { invention: { title, summary, event_id: eventId } } : {}) });
      return { id: r.id, from: r.status, to, ...(eventId ? { event_id: eventId } : {}) };
    });
  }

  /** phase 6, 6-2: fold a duplicate (and its own duplicates) into a canonical request; audited, kept in history. */
  mergeFeatureRequest(actor: string, id: string, into: string, reason: string) {
    return this.sql.transaction(() => {
      if (String(reason ?? "").trim().length < 3) throw new GameError("INVALID_INPUT", "理由が必要です。");
      const r = this.featureRow(id);
      const target = this.featureRow(into);
      if (r.id === target.id) throw new GameError("INVALID_INPUT", "同じ要望にはまとめられません。");
      if (r.canonical_id) throw new GameError("INVALID_INPUT", `すでに ${r.canonical_id} にまとめてあります。`);
      if (target.canonical_id) throw new GameError("INVALID_INPUT", `まとめ先も重複です。${target.canonical_id} にまとめてください。`);
      const now = this.iso();
      const moved = this.sql.all<{ id: string }>("SELECT id FROM feature_requests WHERE id = ? OR canonical_id = ?", r.id, r.id);
      this.sql.run("UPDATE feature_requests SET canonical_id = ?, updated_at = ? WHERE id = ? OR canonical_id = ?", target.id, now, r.id, r.id);
      for (const m of moved)
        this.sql.run(
          "INSERT INTO feature_request_history (id, request_id, from_status, to_status, canonical_id, actor, reason, public_note, created_at) VALUES (?, ?, NULL, 'merged', ?, ?, ?, NULL, ?)",
          randomId("frh"),
          m.id,
          target.id,
          actor,
          reason,
          now,
        );
      this.audit(actor, "feature_request.merge", r.id, reason, { into: target.id, moved: moved.map((m) => m.id) });
      return { id: r.id, into: target.id, moved: moved.length };
    });
  }

  /**
   * phase 6, 6-3: the player's own proposals (propose only: unsupported actions
   * were recorded without the player asking) with the state of the request they
   * count toward (a duplicate follows its canonical request) and the latest note
   * operators left for proposers. Only the player's own words; never the
   * operator, the reason, or the canonical request's text.
   */
  private myProposals(accountId: string) {
    const rows = this.sql.all<{ id: string; world_day: string; structured_intent: string; status: string; canonical_id: string | null; created_at: string; updated_at: string | null }>(
      `SELECT id, world_day, structured_intent, status, canonical_id, created_at, updated_at FROM feature_requests
       WHERE account_id = ? AND structured_intent LIKE '{"kind":"feature"%' ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      accountId,
      MY_PROPOSALS_MAX,
    );
    return rows.map((r) => {
      const root = r.canonical_id ? one<{ status: string }>(this.sql, "SELECT status FROM feature_requests WHERE id = ?", r.canonical_id) : undefined;
      const status = root?.status ?? r.status;
      const note = one<{ public_note: string }>(
        this.sql,
        "SELECT public_note FROM feature_request_history WHERE request_id IN (?, ?) AND public_note IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT 1",
        r.id,
        r.canonical_id ?? r.id,
      );
      const { kind, text } = this.featureText(r.structured_intent);
      return {
        id: r.id,
        wish: text,
        kind,
        world_day: r.world_day,
        status,
        status_text: PROPOSAL_STATUS_TEXT[status] ?? status,
        merged: r.canonical_id ? true : undefined,
        note: note?.public_note ?? undefined,
      };
    });
  }

  /**
   * phase 6, 6-3: proposals of this player that were released and not yet
   * handed to the GM. Marked as told when returned, so the GM hears it once.
   */
  private releasedProposalNews(accountId: string) {
    const fresh = this.myProposals(accountId).filter((p) => p.status === "released");
    if (fresh.length === 0) return undefined;
    const untold = new Set(
      this.sql
        .all<{ id: string }>(`SELECT id FROM feature_requests WHERE account_id = ? AND told_at IS NULL AND id IN (${fresh.map(() => "?").join(", ")})`, accountId, ...fresh.map((p) => p.id))
        .map((r) => r.id),
    );
    const news = fresh.filter((p) => untold.has(p.id));
    if (news.length === 0) return undefined;
    const now = this.iso();
    this.sql.transaction(() => {
      for (const p of news) this.sql.run("UPDATE feature_requests SET told_at = ? WHERE id = ? AND told_at IS NULL", now, p.id);
    });
    return news.map((p) => ({ wish: p.wish, note: p.note }));
  }

  /**
   * phase 6, 6-4: the public history of inventions, newest first: what was
   * added to the world (operator text), when, and how many adventurers asked
   * for it. Proposers are anonymous; no request ids, player words or accounts.
   */
  publicInventions() {
    const inventions = this.sql
      .all<{ world_day: string; payload: string }>("SELECT world_day, payload FROM world_events WHERE type = 'invention.released' AND visibility = 'public' ORDER BY seq DESC LIMIT 100")
      .map((r) => {
        const p = JSON.parse(r.payload) as { kind?: string; title?: string; summary?: string; players?: number };
        return { world_day: r.world_day, kind: String(p.kind ?? "other"), title: String(p.title ?? ""), summary: String(p.summary ?? ""), players: Number(p.players ?? 1) };
      });
    return { world: { name: this.world.name }, inventions };
  }

  /** Events waiting for public projection (consumed by chronicle in later phases). */
  pendingOutbox(limit = 100) {
    return this.sql.all(
      "SELECT o.event_id, o.destination, e.type, e.payload, e.world_day FROM outbox o JOIN world_events e ON e.event_id = o.event_id WHERE o.status = 'pending' ORDER BY e.seq LIMIT ?",
      limit,
    );
  }

  /** Public read model: world overview and counts only (no facts, events or per-player detail). */
  publicSnapshot() {
    return {
      world: { id: this.world.id, name: this.world.name, intro: this.world.intro, day: this.today() },
      stats: {
        accounts: one<{ n: number }>(this.sql, "SELECT COUNT(*) AS n FROM accounts")?.n ?? 0,
        completed_adventures: one<{ n: number }>(this.sql, "SELECT COUNT(*) AS n FROM episodes WHERE status = 'completed'")?.n ?? 0,
      },
      events: this.publicEvents(),
    };
  }

  /**
   * Public encyclopedia (phase 5, 5-1): the world's lore entries with their
   * state. Known entries show their summary. An entry with answers is
   * "unsolved" until one answer fact is world canon; then it is "settled" with
   * that fact's text (and, if a later canon replaced it, what came after).
   * Only public text of the world definition: no world day, player or ids of
   * secret facts. Like "最近の出来事", an answer shows up once the daily report
   * of its world day has run (the next morning), not the moment it is reached.
   */
  publicLore() {
    const regionName = (r: string) => this.world.locations.find((l) => l.id === `loc_${r}`)?.name ?? r;
    const reported = this.reportedDay();
    const visible = (id: string, at: string) => this.initialFacts.has(id) || worldDay(new Date(at)) <= reported;
    const entries = (this.world.lore ?? []).map((e) => {
      const base = { id: e.id, title: e.title, region: e.region, region_name: regionName(e.region), summary: e.summary };
      if (!e.answers) return { ...base, status: "known" as const };
      const ids = e.answers;
      const hit = this.sql
        .all<{ id: string; text: string; superseded_by: string | null; established_at: string }>(
          `SELECT id, text, superseded_by, established_at FROM facts WHERE visibility = 'public' AND status IN ('established', 'superseded') AND id IN (${ids.map(() => "?").join(", ")}) ORDER BY established_at, rowid LIMIT 1`,
          ...ids,
        )
        .filter((f) => visible(f.id, f.established_at))[0];
      if (!hit) return { ...base, status: "unsolved" as const };
      const next = hit.superseded_by
        ? one<{ id: string; text: string; established_at: string }>(
            this.sql,
            "SELECT id, text, established_at FROM facts WHERE id = ? AND visibility = 'public' AND status IN ('established', 'superseded')",
            hit.superseded_by,
          )
        : undefined;
      const later = next && visible(next.id, next.established_at) ? next.text : undefined;
      return { ...base, status: "settled" as const, answer: hit.text, ...(later ? { later } : {}) };
    });
    return { world: { name: this.world.name }, entries };
  }

  /**
   * Public page (phase 3, 3-3; design §7-1: start minimal). The texts of the
   * public canon from the completed daily world reports, newest first: fact
   * texts of the world definition only, without world day, region, scenario,
   * "previously" or any player. Taken from the daily reports, so an ending
   * shows up on the next day's run, not the moment it is reached.
   */
  /**
   * Public page "最近の出来事": one line per world day with canon, newest
   * first (human decision 2026-12-11: coarser than one line per fact). The
   * line is the headline of the day's newspaper when the LLM draft passed the
   * Kernel checks (dailyNews), otherwise the day's first fact text plus how
   * many more there were. Quiet days are skipped. No day, region or ids.
   */
  private publicEvents(limit = 10): string[] {
    const reports = this.sql.all<{ world_day: string; result: string }>(
      "SELECT world_day, result FROM daily_runs WHERE job = 'report' AND status = 'completed' ORDER BY world_day DESC LIMIT 60",
    );
    const news = new Map(
      this.sql
        .all<{ world_day: string; result: string }>("SELECT world_day, result FROM daily_runs WHERE job = 'news' AND status = 'completed' AND world_day >= ?", reports.at(-1)?.world_day ?? "9999")
        .map((r) => [r.world_day, JSON.parse(r.result) as { source?: string; text?: string }]),
    );
    const out: string[] = [];
    for (const r of reports) {
      const items = ((JSON.parse(r.result) as { items?: Array<{ text: string }> }).items ?? []).map((i) => i.text);
      if (items.length === 0) continue;
      const n = news.get(r.world_day);
      const headline = n?.source === "llm" ? newsHeadline(n.text ?? "") : null;
      out.push(headline ?? (items.length > 1 ? `${items[0]}（ほか${items.length - 1}件）` : items[0]!));
      if (out.length >= limit) break;
    }
    return out;
  }

  /**
   * Finished world days where some daily job (DAILY_JOBS) is not completed yet, oldest
   * first, within the last `maxDays` days (and not before the first event).
   * Phase 3, 3-1: called only by the evolution Worker through the game's
   * DailyGate entrypoint.
   */
  dailyPendingDays(maxDays = 7): string[] {
    const today = this.today();
    const first = one<{ d: string | null }>(this.sql, "SELECT MIN(world_day) AS d FROM world_events")?.d ?? addDays(today, -1);
    const windowStart = addDays(today, -maxDays);
    const done = new Set(
      this.sql
        .all<{ world_day: string }>(`SELECT world_day FROM daily_runs WHERE status = 'completed' AND world_day >= ? AND job IN (${DAILY_JOBS.map(() => "?").join(",")})
           GROUP BY world_day HAVING COUNT(DISTINCT job) = ?`,
          windowStart,
          ...DAILY_JOBS,
          DAILY_JOBS.length,
        )
        .map((r) => r.world_day),
    );
    const days: string[] = [];
    for (let d = first > windowStart ? first : windowStart; d < today; d = addDays(d, 1)) if (!done.has(d)) days.push(d);
    return days;
  }

  /**
   * Record the input range of one finished world day (idempotent: a completed
   * run is returned as is, nothing is written). Reads only; the counts are of
   * public material, for the world report of 3-2.
   */
  dailySnapshot(day: string) {
    if (typeof day !== "string" || !isWorldDay(day)) throw new GameError("INVALID_INPUT", "world day must be YYYY-MM-DD");
    if (day >= this.today()) throw new GameError("INVALID_INPUT", "only a finished world day can be snapshotted");
    const runId = `${this.world.id}:${day}:snapshot`;
    const prev = one<{ status: string; result: string | null }>(this.sql, "SELECT status, result FROM daily_runs WHERE run_id = ?", runId);
    if (prev?.status === "completed" && prev.result) return { ...(JSON.parse(prev.result) as Json), replayed: true };
    return this.sql.transaction(() => {
      const range = one<{ from_seq: number | null; to_seq: number | null; n: number; pub: number }>(
        this.sql,
        "SELECT MIN(seq) AS from_seq, MAX(seq) AS to_seq, COUNT(*) AS n, SUM(CASE WHEN visibility = 'public' THEN 1 ELSE 0 END) AS pub FROM world_events WHERE world_day = ?",
        day,
      );
      const facts = this.sql
        .all<{ id: string; established_at: string | null }>(
          "SELECT id, established_at FROM facts WHERE visibility = 'public' AND status IN ('established', 'superseded') AND established_at IS NOT NULL",
        )
        .filter((f) => !this.initialFacts.has(f.id) && worldDay(new Date(f.established_at!)) === day).length;
      const result = {
        run_id: runId,
        world_day: day,
        job: "snapshot",
        input: { from_seq: range?.from_seq ?? null, to_seq: range?.to_seq ?? null },
        events: range?.n ?? 0,
        public_events: range?.pub ?? 0,
        public_facts_established: facts,
      };
      const nowIso = this.iso();
      this.sql.run(
        `INSERT INTO daily_runs (run_id, world_day, job, status, input_from_seq, input_to_seq, result, error, started_at, finished_at)
         VALUES (?, ?, 'snapshot', 'completed', ?, ?, ?, NULL, ?, ?)
         ON CONFLICT(run_id) DO UPDATE SET status = 'completed', input_from_seq = excluded.input_from_seq, input_to_seq = excluded.input_to_seq,
           result = excluded.result, error = NULL, finished_at = excluded.finished_at`,
        runId,
        day,
        result.input.from_seq,
        result.input.to_seq,
        JSON.stringify(result),
        nowIso,
        nowIso,
      );
      return { ...result, replayed: false };
    });
  }

  /**
   * The fixed-form world report of one finished world day (phase 3, 3-2; no
   * LLM). Lists the public canon established that day (texts from the world
   * definition, never player text or names), each with what it replaced and
   * its source event ids. A day without any is a quiet day: nothing is made
   * up (spec §9.1). Idempotent like the snapshot: the first result stays.
   */
  dailyReport(day: string) {
    if (typeof day !== "string" || !isWorldDay(day)) throw new GameError("INVALID_INPUT", "world day must be YYYY-MM-DD");
    if (day >= this.today()) throw new GameError("INVALID_INPUT", "only a finished world day can be reported");
    const runId = `${this.world.id}:${day}:report`;
    const prev = one<{ status: string; result: string | null }>(this.sql, "SELECT status, result FROM daily_runs WHERE run_id = ?", runId);
    if (prev?.status === "completed" && prev.result) return { ...(JSON.parse(prev.result) as Json), replayed: true };
    return this.sql.transaction(() => {
      const ofDay = this.sql
        .all<{ id: string; text: string; source_event_ids: string; established_at: string; superseded_by: string | null }>(
          "SELECT id, text, source_event_ids, established_at, superseded_by FROM facts WHERE visibility = 'public' AND status IN ('established', 'superseded') ORDER BY established_at, rowid",
        )
        .filter((f) => !this.initialFacts.has(f.id) && worldDay(new Date(f.established_at)) === day);
      const ids = new Set(ofDay.map((f) => f.id));
      // A fact replaced the same day appears once, as "previously" of the one that replaced it.
      const items = ofDay
        .filter((f) => !(f.superseded_by && ids.has(f.superseded_by)))
        .map((f) => ({
          fact_id: f.id,
          text: f.text,
          replaced: this.sql
            .all<{ text: string }>("SELECT text FROM facts WHERE superseded_by = ? AND visibility = 'public' ORDER BY rowid", f.id)
            .map((r) => r.text),
          source_event_ids: JSON.parse(f.source_event_ids || "[]") as string[],
        }));
      const lines = items.map((i) => `・${i.text}${i.replaced.length ? `（以前は「${i.replaced.join("」「")}」）` : ""}`);
      const result = {
        run_id: runId,
        world_day: day,
        job: "report",
        world_name: this.world.name,
        quiet: items.length === 0,
        items,
        text: items.length ? lines.join("\n") : "静かな一日だった。",
      };
      const nowIso = this.iso();
      this.sql.run(
        `INSERT INTO daily_runs (run_id, world_day, job, status, input_from_seq, input_to_seq, result, error, started_at, finished_at)
         VALUES (?, ?, 'report', 'completed', NULL, NULL, ?, NULL, ?, ?)
         ON CONFLICT(run_id) DO UPDATE SET status = 'completed', result = excluded.result, error = NULL, finished_at = excluded.finished_at`,
        runId,
        day,
        JSON.stringify(result),
        nowIso,
        nowIso,
      );
      return { ...result, replayed: false };
    });
  }

  /**
   * The anonymous adventure log of one finished world day (phase 3, 3-4;
   * design §7-6: published anonymously, "ある冒険者"). One line per adventure
   * completed that day: scenario title, ending title and outcome. No player,
   * character, epilogue (it can carry secrets and the solution), withdrawn
   * adventures or repeatable jobs. Idempotent like the other daily jobs.
   */
  dailyAdventures(day: string) {
    if (typeof day !== "string" || !isWorldDay(day)) throw new GameError("INVALID_INPUT", "world day must be YYYY-MM-DD");
    if (day >= this.today()) throw new GameError("INVALID_INPUT", "only a finished world day can be logged");
    const runId = `${this.world.id}:${day}:adventures`;
    const prev = one<{ status: string; result: string | null }>(this.sql, "SELECT status, result FROM daily_runs WHERE run_id = ?", runId);
    if (prev?.status === "completed" && prev.result) return { ...(JSON.parse(prev.result) as Json), replayed: true };
    const rows = this.sql
      .all<EpisodeRow>("SELECT * FROM episodes WHERE status = 'completed' AND completed_at IS NOT NULL AND outcome != 'withdrawn' ORDER BY completed_at, rowid")
      .filter((e) => worldDay(new Date(e.completed_at!)) === day);
    const entries = rows.flatMap((e) => {
      const s = this.scenarioFor(e);
      if (s.uniqueness === "repeatable") return [];
      const r = s.resolutions.find((x) => x.id === e.resolution_id);
      if (!r) return [];
      return [{ scenario_title: s.title, ending_title: r.title, outcome: outcomeName(r.outcome) }];
    });
    const result = {
      run_id: runId,
      world_day: day,
      job: "adventures",
      entries,
      lines: entries.map((x) => `ある冒険者が「${x.scenario_title}」に挑み、「${x.ending_title}」で決着した（${x.outcome}）。`),
    };
    const nowIso = this.iso();
    this.sql.run(
      `INSERT INTO daily_runs (run_id, world_day, job, status, input_from_seq, input_to_seq, result, error, started_at, finished_at)
       VALUES (?, ?, 'adventures', 'completed', NULL, NULL, ?, NULL, ?, ?)
       ON CONFLICT(run_id) DO UPDATE SET status = 'completed', result = excluded.result, error = NULL, finished_at = excluded.finished_at`,
      runId,
      day,
      JSON.stringify(result),
      nowIso,
      nowIso,
    );
    return { ...result, replayed: false };
  }

  /**
   * Scenario inventory of a finished world day (phase 4, 4-1). Counts, with
   * the world as it is when the job runs (the next morning), the adventures a
   * brand-new level-1 character could start: one-off ones per region (the
   * newcomer inventory, checked against NEWCOMER_TARGETS), repeatable jobs,
   * and what is closed for everyone (decided by the world or lost
   * dependencies). Also how many adventures were started that day. Operator
   * console only; idempotent like the other daily jobs.
   */
  dailyInventory(day: string) {
    if (typeof day !== "string" || !isWorldDay(day)) throw new GameError("INVALID_INPUT", "world day must be YYYY-MM-DD");
    if (day >= this.today()) throw new GameError("INVALID_INPUT", "only a finished world day can be counted");
    const runId = `${this.world.id}:${day}:inventory`;
    const prev = one<{ status: string; result: string | null }>(this.sql, "SELECT status, result FROM daily_runs WHERE run_id = ?", runId);
    if (prev?.status === "completed" && prev.result) return { ...(JSON.parse(prev.result) as Json), replayed: true };
    const regions = this.newcomerInventory();
    const started = this.sql
      .all<{ scenario_id: string; started_at: string }>("SELECT scenario_id, started_at FROM episodes")
      .filter((e) => worldDay(new Date(e.started_at)) === day);
    const startedBy: Record<string, number> = {};
    for (const e of started) startedBy[e.scenario_id] = (startedBy[e.scenario_id] ?? 0) + 1;
    const below = Object.entries(NEWCOMER_TARGETS)
      .filter(([region, target]) => (regions[region]?.newcomer.length ?? 0) < target)
      .map(([region, target]) => ({ region, target, have: regions[region]?.newcomer.length ?? 0 }));
    const result = {
      run_id: runId,
      world_day: day,
      job: "inventory",
      regions,
      targets: NEWCOMER_TARGETS,
      below_target: below,
      started: { total: started.length, by_scenario: startedBy },
    };
    const nowIso = this.iso();
    this.sql.run(
      `INSERT INTO daily_runs (run_id, world_day, job, status, input_from_seq, input_to_seq, result, error, started_at, finished_at)
       VALUES (?, ?, 'inventory', 'completed', NULL, NULL, ?, NULL, ?, ?)
       ON CONFLICT(run_id) DO UPDATE SET status = 'completed', result = excluded.result, error = NULL, finished_at = excluded.finished_at`,
      runId,
      day,
      JSON.stringify(result),
      nowIso,
      nowIso,
    );
    return { ...result, replayed: false };
  }

  /** The latest version of every scenario. */
  private latestScenarios(): CompiledScenario[] {
    const latest = new Map<string, CompiledScenario>();
    for (const s of this.scenarios.values()) {
      const cur = latest.get(s.id);
      if (!cur || s.version > cur.version) latest.set(s.id, s);
    }
    return [...latest.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  /** What a brand-new level-1 character could start now, per region (4-1). */
  private newcomerInventory() {
    const newcomer = { character_id: "__newcomer__", level: 1 } as unknown as CharacterSheet;
    const regions: Record<string, { newcomer: string[]; repeatable: string[]; closed: string[] }> = {};
    for (const s of this.latestScenarios()) {
      const r = (regions[s.region] ??= { newcomer: [], repeatable: [], closed: [] });
      const e = this.eligibility(newcomer, s);
      if (e.available) (s.uniqueness === "repeatable" ? r.repeatable : r.newcomer).push(s.id);
      else if (this.scenarioDecidedByWorld(s) || s.dependencies.some((d) => !this.dependencyOk(d))) r.closed.push(s.id);
    }
    return regions;
  }

  /**
   * The brief for an LLM scenario draft (phase 4, 4-5). Picks the region that
   * needs a new one-off adventure for newcomers most (below NEWCOMER_TARGETS
   * first, then the fewest open), and gathers public material only: places,
   * living NPCs' public profiles, public canon, the titles and public
   * summaries of the region's adventures, items and monsters. Never NPC
   * goals/fears/secrets, secret facts, or any scenario's triggers/resolutions
   * (design §4: do not copy existing solutions, do not leak).
   */
  scenarioBrief(day: string) {
    if (typeof day !== "string" || !isWorldDay(day)) throw new GameError("INVALID_INPUT", "world day must be YYYY-MM-DD");
    const inv = this.newcomerInventory();
    const regionIds = [...new Set(this.world.locations.map((l) => l.region))].sort();
    const need = regionIds
      .map((region) => ({ region, have: inv[region]?.newcomer.length ?? 0, target: (NEWCOMER_TARGETS as Record<string, number>)[region] ?? 0 }))
      .sort((a, b) => Math.max(0, b.target - b.have) - Math.max(0, a.target - a.have) || a.have - b.have || a.region.localeCompare(b.region));
    const pick = need[0]!;
    // 5-5: a subject players keep asking about takes the day's draft (a lore entry and the adventure that settles it).
    const inquiry = this.inquiryForDraft(day);
    const region = inquiry?.region ?? pick.region;
    const locations = this.world.locations.filter((l) => l.region === region);
    const locIds = new Set(locations.map((l) => l.id));
    return {
      world_id: this.world.id,
      world_day: day,
      world_name: this.world.name,
      draft_id: `gen_${day.replace(/-/g, "")}`,
      region,
      why: inquiry
        ? `inquiry (${inquiry.players} players)`
        : pick.have < pick.target
          ? `newcomer adventures ${pick.have}/${pick.target}`
          : `fewest open newcomer adventures (${pick.have})`,
      inquiry,
      lore_id: `lore_gen_${day.replace(/-/g, "")}`,
      lore: (this.world.lore ?? []).filter((e) => e.region === region).map((e) => ({ title: e.title, summary: e.summary })),
      locations: locations.map((l) => ({ id: l.id, name: l.name, description: l.description })),
      npcs: this.world.npcs
        .filter((n) => locIds.has(n.location) && this.entityStatus(n.id) === "alive")
        .map((n) => ({ id: n.id, name: n.name, role: n.role, location: n.location, profile: n.publicProfile })),
      facts: this.sql
        .all<{ id: string; text: string }>("SELECT id, text FROM facts WHERE status = 'established' AND visibility = 'public' ORDER BY established_at DESC LIMIT 40")
        .map((f) => ({ id: f.id, text: f.text })),
      adventures: this.latestScenarios()
        .filter((s) => s.region === region)
        .map((s) => ({ title: s.title, summary: s.publicSummary })),
      items: this.world.items.filter((i) => i.kind === "consumable" || i.kind === "tool").map((i) => ({ id: i.id, name: i.name })),
      monsters: this.world.monsters.map((m) => ({ id: m.id, name: m.name })),
    };
  }

  /**
   * Checks an LLM scenario draft (phase 4, 4-5). The draft is JSON
   * `{ facts?: [{id, text}], scenario: {...} }`: the scenario DSL plus the new
   * public facts its endings set. The same compiler as hand-written
   * scenarios, plus policy for drafts: playable now by a level-1 newcomer in
   * the brief's region, one-off per character, endings set only the draft's
   * own facts (one exclusive group) and never change NPCs. Nothing is
   * registered: a human adopts a draft by putting it in the repository.
   */
  async checkScenarioDraft(raw: string, brief: { draft_id: string; region: string; lore_id?: string; inquiry?: { subject: string } | null }) {
    const errors: string[] = [];
    const warnings: string[] = [];
    let source: Record<string, unknown> | undefined;
    let facts: Array<{ id: string; text: string }> = [];
    let lore: LoreDef | null = null;
    if (raw.length > SCENARIO_DRAFT_MAX_CHARS) errors.push(`too long (${raw.length} chars)`);
    else {
      try {
        const parsed = JSON.parse(raw.replace(/^\s*```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "")) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
        const o = parsed as Record<string, unknown>;
        if (!o.scenario || typeof o.scenario !== "object" || Array.isArray(o.scenario)) throw new Error("no scenario object");
        source = { ...(o.scenario as Record<string, unknown>), id: brief.draft_id, version: 1, schemaVersion: 1 };
        const rawFacts = Array.isArray(o.facts) ? o.facts : [];
        if (rawFacts.length > SCENARIO_DRAFT_MAX_FACTS) errors.push(`at most ${SCENARIO_DRAFT_MAX_FACTS} new facts`);
        const known = new Set(this.world.facts.map((f) => f.id));
        for (const f of rawFacts.slice(0, SCENARIO_DRAFT_MAX_FACTS)) {
          const id = (f as { id?: unknown })?.id;
          const text = (f as { text?: unknown })?.text;
          if (typeof id !== "string" || !/^fact_gen_[a-z0-9_]{1,48}$/.test(id)) errors.push(`facts: id must look like fact_gen_xxx (${String(id).slice(0, 40)})`);
          else if (known.has(id) || facts.some((x) => x.id === id)) errors.push(`facts: duplicate id ${id}`);
          else if (typeof text !== "string" || text.length < 4 || text.length > 120) errors.push(`facts: ${id} text must be 4-120 chars`);
          else facts.push({ id, text });
        }
        // 5-5: a lore draft answers the inquiry with an open encyclopedia entry whose answers are the draft's facts.
        if (brief.inquiry) {
          const l = o.lore as { title?: unknown; summary?: unknown } | undefined;
          const title = typeof l?.title === "string" ? l.title.trim() : "";
          const summary = typeof l?.summary === "string" ? l.summary.trim() : "";
          if (!l || typeof l !== "object") errors.push("lore: an entry {title, summary} is required");
          else if (title.length < 2 || title.length > LORE_DRAFT_TITLE_MAX) errors.push(`lore: title must be 2-${LORE_DRAFT_TITLE_MAX} chars`);
          else if (summary.length < 10 || summary.length > LORE_DRAFT_SUMMARY_MAX) errors.push(`lore: summary must be 10-${LORE_DRAFT_SUMMARY_MAX} chars`);
          else lore = { id: brief.lore_id ?? `lore_${brief.draft_id}`, title, region: brief.region, summary, answers: facts.map((f) => f.id) };
          if (lore && (this.world.lore ?? []).some((e) => e.title === lore!.title)) errors.push(`lore: an entry titled ${lore.title} exists`);
        }
      } catch (e) {
        errors.push(`not valid JSON: ${(e as Error).message.slice(0, 120)}`);
      }
    }
    let title: string | null = null;
    if (source) {
      const base = catalogOf(this.world);
      const own = new Set(facts.map((f) => f.id));
      const catalog = {
        ...base,
        facts: new Set([...base.facts, ...own]),
        factGroups: new Map([...(base.factGroups ?? new Map<string, string>()), ...facts.map((f) => [f.id, brief.draft_id] as [string, string])]),
      };
      const r = await compileScenario(source, catalog);
      for (const w of r.warnings) warnings.push(`${w.path}: ${w.message}`);
      if (!r.ok) for (const e of r.errors) errors.push(`${e.path}: ${e.message}`);
      else {
        const sc = r.scenario;
        title = sc.title;
        if (sc.region !== brief.region) errors.push(`region must be ${brief.region}`);
        if (sc.uniqueness !== "unique_per_character") errors.push("uniqueness must be unique_per_character");
        const e = this.eligibility({ character_id: "__newcomer__", level: 1 } as unknown as CharacterSheet, sc);
        if (!e.available) errors.push(`a level-1 newcomer cannot start it now (${e.reason})`);
        sc.resolutions.forEach((res, i) =>
          res.worldEffects.forEach((w, j) => {
            if (w.op === "set_entity_status") errors.push(`resolutions[${i}].worldEffects[${j}]: drafts must not change NPCs`);
            else if (!own.has(w.fact)) errors.push(`resolutions[${i}].worldEffects[${j}]: drafts may set only their own new facts (${w.fact})`);
          }),
        );
        const used = new Set(sc.resolutions.flatMap((res) => res.worldEffects.flatMap((w) => (w.op === "set_fact" ? [w.fact] : []))));
        for (const f of own) if (!used.has(f)) (lore ? errors : warnings).push(`facts: ${f} is never set by an ending`);
        if (lore) {
          if (!lore.answers?.length) errors.push("lore: needs at least one answer fact");
          // The same check as the world's own entries, on the world with this draft adopted.
          const adopted: WorldDef = {
            ...this.world,
            facts: [...this.world.facts, ...facts.map((f) => ({ id: f.id, text: f.text, visibility: "public" as const, group: brief.draft_id }))],
            lore: [...(this.world.lore ?? []), lore],
          };
          for (const e of loreDefinitionErrors(adopted)) if (e.startsWith(`${lore.id}:`)) errors.push(`lore: ${e}`);
        }
        const regionLocs = new Set(this.world.locations.filter((l) => l.region === brief.region).map((l) => l.id));
        sc.nodes.forEach((n, i) => regionLocs.has(n.location) || warnings.push(`nodes[${i}]: location ${n.location} is outside ${brief.region}`));
      }
      // The input had no secrets; a secret's text in the draft would be a leak all the same.
      const secrets = [
        ...this.world.npcs.flatMap((n) => [...n.secrets, ...n.goals, ...n.fears]),
        ...this.world.facts.filter((f) => f.visibility === "secret").map((f) => f.text),
      ].filter((x) => x.length >= 8);
      if (secrets.some((x) => raw.includes(x))) errors.push("contains secret text of the world");
    }
    return {
      ok: errors.length === 0,
      title,
      errors: errors.slice(0, 40).map((e) => e.slice(0, 240)),
      warnings: warnings.slice(0, 40).map((w) => w.slice(0, 240)),
      draft: source ? { ...(lore ? { lore } : {}), facts, scenario: source } : null,
    };
  }

  /**
   * The day's LLM scenario draft (phase 4, 4-5). evolution sends a draft
   * written from scenarioBrief (newest day only, within its own budget); the
   * Kernel checks it (checkScenarioDraft) and stores the draft with the
   * result, valid or rejected, for the operator console. Never registered or
   * shown to players: a human adopts it by putting the JSON in the repository
   * (design §7-1, route C). Idempotent like the other daily jobs.
   */
  async dailyScenarioDraft(day: string, draft: { text?: string | null; model?: string; used_tokens?: number; reason?: string } = {}) {
    if (typeof day !== "string" || !isWorldDay(day)) throw new GameError("INVALID_INPUT", "world day must be YYYY-MM-DD");
    if (day >= this.today()) throw new GameError("INVALID_INPUT", "only a finished world day can be drafted for");
    const runId = `${this.world.id}:${day}:scenario_draft`;
    const prev = one<{ status: string; result: string | null }>(this.sql, "SELECT status, result FROM daily_runs WHERE run_id = ?", runId);
    if (prev?.status === "completed" && prev.result) return { ...(JSON.parse(prev.result) as Json), replayed: true };
    const brief = this.scenarioBrief(day);
    const raw = typeof draft.text === "string" ? draft.text.trim() : "";
    const checked = raw ? await this.checkScenarioDraft(raw, brief) : null;
    const again = one<{ status: string; result: string | null }>(this.sql, "SELECT status, result FROM daily_runs WHERE run_id = ?", runId);
    if (again?.status === "completed" && again.result) return { ...(JSON.parse(again.result) as Json), replayed: true };
    const result = {
      run_id: runId,
      world_day: day,
      job: "scenario_draft",
      status: !checked ? "none" : checked.ok ? "valid" : "rejected",
      draft_id: brief.draft_id,
      region: brief.region,
      why: brief.why,
      inquiry: brief.inquiry,
      title: checked?.title ?? null,
      errors: checked?.errors ?? [],
      warnings: checked?.warnings ?? [],
      draft: checked?.draft ?? null,
      // the raw text only when it could not be read as a draft at all (to see what went wrong)
      raw: checked && !checked.draft ? raw.slice(0, 4000) : null,
      model: typeof draft.model === "string" ? draft.model.slice(0, 64) : null,
      used_tokens: typeof draft.used_tokens === "number" && Number.isFinite(draft.used_tokens) ? Math.max(0, Math.round(draft.used_tokens)) : null,
      reason: checked ? null : typeof draft.reason === "string" ? draft.reason.slice(0, 120) : "no draft",
    };
    const nowIso = this.iso();
    this.sql.run(
      `INSERT INTO daily_runs (run_id, world_day, job, status, input_from_seq, input_to_seq, result, error, started_at, finished_at)
       VALUES (?, ?, 'scenario_draft', 'completed', NULL, NULL, ?, NULL, ?, ?)
       ON CONFLICT(run_id) DO UPDATE SET status = 'completed', result = excluded.result, error = NULL, finished_at = excluded.finished_at`,
      runId,
      day,
      JSON.stringify(result),
      nowIso,
      nowIso,
    );
    return { ...result, replayed: false };
  }

  /**
   * The material of the weekly ensemble story (phase 4, 4-6): the public canon
   * of the 7 world days ending on `day` (from the stored world reports) and
   * the anonymous adventure log of those days (scenario and ending titles
   * only, no players). Due only when `day` is a Sunday (the week is Monday to
   * Sunday). Public material only, like the newspaper's.
   */
  ensembleSource(day: string) {
    if (typeof day !== "string" || !isWorldDay(day)) throw new GameError("INVALID_INPUT", "world day must be YYYY-MM-DD");
    const from = addDays(day, -6);
    const runs = (job: string) =>
      this.sql.all<{ world_day: string; result: string }>(
        "SELECT world_day, result FROM daily_runs WHERE job = ? AND status = 'completed' AND world_day >= ? AND world_day <= ? ORDER BY world_day",
        job,
        from,
        day,
      );
    const items = runs("report").flatMap((r) =>
      ((JSON.parse(r.result) as { items?: Array<{ text: string; replaced: string[] }> }).items ?? []).map((i) => ({ day: r.world_day, text: i.text, replaced: i.replaced ?? [] })),
    );
    const lines = runs("adventures").flatMap((r) => ((JSON.parse(r.result) as { lines?: string[] }).lines ?? []).map((text) => ({ day: r.world_day, text })));
    return {
      world_id: this.world.id,
      world_name: this.world.name,
      world_day: day,
      due: new Date(`${day}T00:00:00Z`).getUTCDay() === 0,
      week_from: from,
      week_to: day,
      quiet: items.length === 0 && lines.length === 0,
      items,
      lines,
    };
  }

  /**
   * The weekly ensemble story (phase 4, 4-6; spec §9 群像小説). On Sundays
   * evolution may hand in an LLM story that ties the week's adventures
   * together; the Kernel checks it with the newspaper's rules against the
   * week's material (no made-up names, no secrets, no players, no markup)
   * and stores it, accepted or rejected, for the operator console. There is
   * no fixed form: a week without an accepted story simply has none. Other
   * days are recorded as not due. Idempotent like the other daily jobs.
   */
  dailyEnsemble(day: string, draft: { text?: string | null; model?: string; used_tokens?: number; reason?: string } = {}) {
    if (typeof day !== "string" || !isWorldDay(day)) throw new GameError("INVALID_INPUT", "world day must be YYYY-MM-DD");
    if (day >= this.today()) throw new GameError("INVALID_INPUT", "only a finished world day can be written about");
    const runId = `${this.world.id}:${day}:ensemble`;
    const prev = one<{ status: string; result: string | null }>(this.sql, "SELECT status, result FROM daily_runs WHERE run_id = ?", runId);
    if (prev?.status === "completed" && prev.result) return { ...(JSON.parse(prev.result) as Json), replayed: true };
    const src = this.ensembleSource(day);
    const text = src.due && typeof draft.text === "string" ? draft.text.trim() : "";
    const violations = text
      ? this.newsViolations(text, { items: [...src.items.map((i) => ({ text: i.text, replaced: i.replaced })), ...src.lines.map((l) => ({ text: l.text, replaced: [] }))] }, ENSEMBLE_MAX_CHARS)
      : [];
    const status = !src.due ? "not_due" : !text ? "none" : violations.length ? "rejected" : "accepted";
    const result = {
      run_id: runId,
      world_day: day,
      job: "ensemble",
      status,
      week_from: src.week_from,
      week_to: src.week_to,
      title: status === "accepted" ? text.split("\n")[0]!.slice(0, 60) : null,
      text: status === "accepted" ? text : null,
      violations,
      model: typeof draft.model === "string" ? draft.model.slice(0, 64) : null,
      used_tokens: typeof draft.used_tokens === "number" && Number.isFinite(draft.used_tokens) ? Math.max(0, Math.round(draft.used_tokens)) : null,
      reason: status === "none" ? (src.quiet ? "quiet week" : typeof draft.reason === "string" ? draft.reason.slice(0, 120) : "no draft") : null,
    };
    const nowIso = this.iso();
    this.sql.run(
      `INSERT INTO daily_runs (run_id, world_day, job, status, input_from_seq, input_to_seq, result, error, started_at, finished_at)
       VALUES (?, ?, 'ensemble', 'completed', NULL, NULL, ?, NULL, ?, ?)
       ON CONFLICT(run_id) DO UPDATE SET status = 'completed', result = excluded.result, error = NULL, finished_at = excluded.finished_at`,
      runId,
      day,
      JSON.stringify(result),
      nowIso,
      nowIso,
    );
    return { ...result, replayed: false };
  }

  /**
   * phase 6, 6-6: the material of the day's triage draft. The new requests are
   * the canonical feature-type requests no operator has read yet (submitted,
   * recorded on or before `day`); the known ones are the other canonical
   * requests, as candidates of duplicates. Player text is flattened and cut
   * short, like inquiries for lore drafts. With it, the public names an
   * answer may point at: encyclopedia titles, regions and the act actions.
   * No accounts, players or operator notes.
   */
  triageSource(day: string) {
    if (typeof day !== "string" || !isWorldDay(day)) throw new GameError("INVALID_INPUT", "world day must be YYYY-MM-DD");
    const flat = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/[`「」『』{}<>]/g, "").replace(/\s+/g, " ").trim().slice(0, TRIAGE_TEXT_MAX);
    const rows = this.sql
      .all<{ id: string; structured_intent: string; status: string; world_day: string }>(
        `SELECT id, structured_intent, status, world_day FROM feature_requests WHERE ${FEATURE_REQUEST_SQL} AND canonical_id IS NULL AND world_day <= ? ORDER BY created_at DESC, rowid DESC`,
        day,
      )
      .map((r) => {
        const t = this.featureText(r.structured_intent);
        return { id: r.id, status: r.status, kind: t.kind, region: t.region, text: flat(t.text) };
      })
      .filter((r) => r.text);
    const fresh = rows.filter((r) => r.status === "submitted").slice(0, TRIAGE_MAX_NEW);
    const known = rows.filter((r) => r.status !== "submitted").slice(0, TRIAGE_MAX_KNOWN);
    return {
      world_id: this.world.id,
      world_name: this.world.name,
      world_day: day,
      due: fresh.length > 0,
      requests: fresh.map(({ status: _s, ...r }) => r),
      known: known.map((r) => ({ id: r.id, kind: r.kind, status: r.status, text: r.text })),
      lore: (this.world.lore ?? []).map((e) => ({ title: e.title, region: e.region })),
      regions: [...new Set(this.world.locations.map((l) => l.region))],
      actions: ACTION_IDS.filter((a) => a !== "propose"),
    };
  }

  /**
   * phase 6, 6-6: the day's triage draft. evolution may hand in an LLM answer
   * (JSON: for each new request, a likely duplicate, whether data, the DSL or
   * code could make it, a short note, related public names). The Kernel keeps
   * only items that refer to the day's new requests and known ids, with an
   * approach from the list and names from the source; it stores the result
   * for the console and never changes a request (people decide, spec §10.3).
   */
  dailyTriage(day: string, draft: { text?: string | null; model?: string; used_tokens?: number; reason?: string } = {}) {
    if (typeof day !== "string" || !isWorldDay(day)) throw new GameError("INVALID_INPUT", "world day must be YYYY-MM-DD");
    if (day >= this.today()) throw new GameError("INVALID_INPUT", "only a finished world day can be triaged");
    const runId = `${this.world.id}:${day}:triage`;
    const prev = one<{ status: string; result: string | null }>(this.sql, "SELECT status, result FROM daily_runs WHERE run_id = ?", runId);
    if (prev?.status === "completed" && prev.result) return { ...(JSON.parse(prev.result) as Json), replayed: true };
    const src = this.triageSource(day);
    const raw = src.due && typeof draft.text === "string" ? draft.text.trim() : "";
    const errors: string[] = [];
    const items: Array<{ id: string; duplicate_of: string | null; approach: string; note: string; related: string[] }> = [];
    if (raw) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw.replace(/^\s*```(?:json)?\s*/i, "").replace(/\s*```\s*$/, ""));
      } catch {
        errors.push("not JSON");
      }
      const list = parsed && typeof parsed === "object" ? (parsed as { items?: unknown }).items : undefined;
      if (parsed !== undefined && !Array.isArray(list)) errors.push("items: not a list");
      const fresh = new Set(src.requests.map((r) => r.id));
      const all = new Set([...fresh, ...src.known.map((r) => r.id)]);
      const names = new Set([...src.lore.map((e) => e.title), ...src.regions, ...src.actions]);
      const seen = new Set<string>();
      for (const [i, x] of (Array.isArray(list) ? list : []).slice(0, TRIAGE_MAX_NEW * 2).entries()) {
        const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
        const id = String(o.id ?? "");
        const dup = o.duplicate_of === null || o.duplicate_of === undefined || o.duplicate_of === "" ? null : String(o.duplicate_of);
        const approach = String(o.approach ?? "");
        const note = String(o.note ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
        if (!fresh.has(id)) { errors.push(`items[${i}]: unknown request ${id.slice(0, 40)}`); continue; }
        if (seen.has(id)) { errors.push(`items[${i}]: ${id} twice`); continue; }
        if (dup !== null && (dup === id || !all.has(dup))) { errors.push(`items[${i}]: unknown duplicate_of ${dup.slice(0, 40)}`); continue; }
        if (!(TRIAGE_APPROACHES as readonly string[]).includes(approach)) { errors.push(`items[${i}]: approach ${approach.slice(0, 20)}`); continue; }
        if (note.length > TRIAGE_NOTE_MAX) { errors.push(`items[${i}]: note over ${TRIAGE_NOTE_MAX} chars`); continue; }
        seen.add(id);
        const related = (Array.isArray(o.related) ? o.related : []).map(String).filter((n) => names.has(n));
        items.push({ id, duplicate_of: dup, approach, note, related: [...new Set(related)].slice(0, TRIAGE_RELATED_MAX) });
      }
    }
    const status = !src.due ? "quiet" : !raw ? "none" : items.length === 0 ? "rejected" : items.length < src.requests.length || errors.length ? "partial" : "valid";
    const result = {
      run_id: runId,
      world_day: day,
      job: "triage",
      status,
      requests: src.requests.length,
      items,
      errors: errors.slice(0, 20),
      model: typeof draft.model === "string" ? draft.model.slice(0, 64) : null,
      used_tokens: typeof draft.used_tokens === "number" && Number.isFinite(draft.used_tokens) ? Math.max(0, Math.round(draft.used_tokens)) : null,
      reason: status === "none" ? (typeof draft.reason === "string" ? draft.reason.slice(0, 120) : "no draft") : null,
    };
    const nowIso = this.iso();
    this.sql.run(
      `INSERT INTO daily_runs (run_id, world_day, job, status, input_from_seq, input_to_seq, result, error, started_at, finished_at)
       VALUES (?, ?, 'triage', 'completed', NULL, NULL, ?, NULL, ?, ?)
       ON CONFLICT(run_id) DO UPDATE SET status = 'completed', result = excluded.result, error = NULL, finished_at = excluded.finished_at`,
      runId,
      day,
      JSON.stringify(result),
      nowIso,
      nowIso,
    );
    return { ...result, replayed: false };
  }

  /** phase 6, 6-6: the latest triage suggestion for each request (newest draft wins). */
  private triageSuggestions() {
    const out = new Map<string, { world_day: string; duplicate_of: string | null; approach: string; note: string; related: string[] }>();
    const runs = this.sql.all<{ world_day: string; result: string }>(
      "SELECT world_day, result FROM daily_runs WHERE job = 'triage' AND status = 'completed' AND (result LIKE '%\"status\":\"valid\"%' OR result LIKE '%\"status\":\"partial\"%') ORDER BY world_day DESC LIMIT 30",
    );
    for (const r of runs)
      for (const it of (JSON.parse(r.result) as { items?: Array<{ id: string; duplicate_of: string | null; approach: string; note: string; related: string[] }> }).items ?? [])
        if (!out.has(it.id)) out.set(it.id, { world_day: r.world_day, duplicate_of: it.duplicate_of, approach: it.approach, note: it.note, related: it.related });
    return out;
  }

  /**
   * Consequences of a finished world day (phase 4, 4-2; spec §7.1), without an
   * LLM: which roles of the world (world.roles) became vacant that day because
   * their holders stopped being alive (world.entity_status_changed events),
   * which adventures were cut short by lost dependencies (the replan requests
   * of that day), and every role vacant now. Each item keeps its source event
   * ids. Operator console only; 4-3 opens successor adventures from these.
   * Idempotent like the other daily jobs.
   */
  dailyConsequence(day: string) {
    if (typeof day !== "string" || !isWorldDay(day)) throw new GameError("INVALID_INPUT", "world day must be YYYY-MM-DD");
    if (day >= this.today()) throw new GameError("INVALID_INPUT", "only a finished world day can be read");
    const runId = `${this.world.id}:${day}:consequence`;
    const prev = one<{ status: string; result: string | null }>(this.sql, "SELECT status, result FROM daily_runs WHERE run_id = ?", runId);
    if (prev?.status === "completed" && prev.result) return { ...(JSON.parse(prev.result) as Json), replayed: true };
    const npcName = (id: string) => this.world.npcs.find((n) => n.id === id)?.name ?? id;
    const holderAlive = (id: string) => this.entityStatus(id) === "alive";
    const roles = this.world.roles ?? [];
    // NPCs that stopped being alive that day, with the events that did it.
    const lostToday = new Map<string, { status: string; events: string[] }>();
    for (const e of this.sql.all<{ event_id: string; payload: string }>(
      "SELECT event_id, payload FROM world_events WHERE type = 'world.entity_status_changed' AND world_day = ? ORDER BY seq",
      day,
    )) {
      const p = JSON.parse(e.payload) as { entity_id?: string; status?: string };
      if (!p.entity_id || !p.status || p.status === "alive") continue;
      const cur = lostToday.get(p.entity_id) ?? { status: p.status, events: [] };
      cur.status = p.status;
      cur.events.push(e.event_id);
      lostToday.set(p.entity_id, cur);
    }
    const vacancy = (r: (typeof roles)[number]) => ({
      role_id: r.id,
      name: r.name,
      region: r.region,
      need: r.need,
      lost: r.holders.map((h) => ({ npc: h, name: npcName(h), status: this.entityStatus(h) ?? "unknown" })),
      successors: (r.successors ?? []).filter(holderAlive).map((h) => ({ npc: h, name: npcName(h) })),
    });
    const vacantNow = roles.filter((r) => this.roleVacant(r));
    // Facts established that day that vacate a role (e.g. the holder quit), with their source events.
    const factToday = (id: string) =>
      one<{ established_at: string; source_event_ids: string }>(this.sql, "SELECT established_at, source_event_ids FROM facts WHERE id = ? AND status = 'established'", id);
    const vacatedToday = (r: (typeof roles)[number]) =>
      (r.vacatedBy ?? []).filter((f) => {
        const row = factToday(f);
        return !!row && worldDay(new Date(row.established_at)) === day;
      });
    const newVacancies = vacantNow
      .filter((r) => r.holders.some((h) => lostToday.has(h)) || vacatedToday(r).length > 0)
      .map((r) => ({
        ...vacancy(r),
        source_event_ids: [
          ...r.holders.flatMap((h) => lostToday.get(h)?.events ?? []),
          ...vacatedToday(r).flatMap((f) => JSON.parse(factToday(f)!.source_event_ids) as string[]),
        ],
      }));
    // 4-3: the morning after a role becomes vacant, its vacancy fact becomes canon (successor adventures require it).
    // Every role vacant now whose fact is missing gets it, so roles that were already vacant before 4-3 open too.
    // A vacancy fact that was established or superseded before is not brought back.
    const establishedFacts: string[] = [];
    const sourcesOf = (r: (typeof roles)[number]): string[] => {
      const fresh = newVacancies.find((v) => v.role_id === r.id);
      if (fresh) return fresh.source_event_ids;
      const holderEvents = r.holders.flatMap((h) =>
        this.sql
          .all<{ event_id: string; payload: string }>("SELECT event_id, payload FROM world_events WHERE type = 'world.entity_status_changed' ORDER BY seq")
          .filter((e) => (JSON.parse(e.payload) as { entity_id?: string }).entity_id === h)
          .slice(-1)
          .map((e) => e.event_id),
      );
      const factEvents = (r.vacatedBy ?? []).flatMap((f) => {
        const row = factToday(f);
        return row ? (JSON.parse(row.source_event_ids) as string[]) : [];
      });
      return [...holderEvents, ...factEvents];
    };
    for (const role of vacantNow) {
      const def = role.vacancyFact ? this.world.facts.find((f) => f.id === role.vacancyFact) : undefined;
      if (!def || def.visibility !== "public") continue;
      if (one(this.sql, "SELECT 1 FROM facts WHERE id = ?", def.id)) continue;
      const evId = this.emit({
        type: "world.fact_established",
        visibility: "public",
        causedBy: sourcesOf(role),
        payload: { fact_id: def.id, summary: def.text, reason: "role_vacant", role_id: role.id },
      });
      this.sql.run(
        "INSERT INTO facts (id, text, status, visibility, source_event_ids, established_at) VALUES (?, ?, 'established', 'public', ?, ?)",
        def.id,
        def.text,
        JSON.stringify([evId]),
        this.iso(),
      );
      establishedFacts.push(def.id);
    }
    // NPCs lost that day who hold no defined role (reported so a role can be added if needed).
    const roleHolders = new Set(roles.flatMap((r) => r.holders));
    const unassigned = [...lostToday].filter(([id]) => !roleHolders.has(id)).map(([id, v]) => ({ npc: id, name: npcName(id), status: v.status, source_event_ids: v.events }));
    // Adventures concluded because a dependency was lost (Kernel fallback, followup daily_request).
    const replans: Record<string, { count: number; lost: string[] }> = {};
    for (const r of this.sql.all<{ structured_intent: string }>("SELECT structured_intent FROM feature_requests WHERE world_day = ?", day)) {
      const x = JSON.parse(r.structured_intent) as { kind?: string; scenario?: string; lost_dependencies?: string[] };
      if (x.kind !== "replan" || !x.scenario) continue;
      const cur = (replans[x.scenario] ??= { count: 0, lost: [] });
      cur.count++;
      for (const l of x.lost_dependencies ?? []) if (!cur.lost.includes(l)) cur.lost.push(l);
    }
    const result = {
      run_id: runId,
      world_day: day,
      job: "consequence",
      new_vacancies: newVacancies,
      unassigned_losses: unassigned,
      cut_short: Object.entries(replans).map(([scenario, v]) => ({ scenario, count: v.count, lost: v.lost })),
      vacant_roles: vacantNow.map(vacancy),
      established_facts: establishedFacts,
      quiet: newVacancies.length === 0 && unassigned.length === 0 && Object.keys(replans).length === 0,
    };
    const nowIso = this.iso();
    this.sql.run(
      `INSERT INTO daily_runs (run_id, world_day, job, status, input_from_seq, input_to_seq, result, error, started_at, finished_at)
       VALUES (?, ?, 'consequence', 'completed', NULL, NULL, ?, NULL, ?, ?)
       ON CONFLICT(run_id) DO UPDATE SET status = 'completed', result = excluded.result, error = NULL, finished_at = excluded.finished_at`,
      runId,
      day,
      JSON.stringify(result),
      nowIso,
      nowIso,
    );
    return { ...result, replayed: false };
  }

  /** A role is vacant when nobody took it over (fillFacts) and its holders are gone or a vacating fact is canon. */
  private roleVacant(r: WorldDef["roles"][number]): boolean {
    if ((r.fillFacts ?? []).some((f) => this.factEstablished(f))) return false;
    const holdersGone = r.holders.length > 0 && !r.holders.some((h) => this.entityStatus(h) === "alive");
    return holdersGone || (r.vacatedBy ?? []).some((f) => this.factEstablished(f));
  }

  /**
   * The daily newspaper (phase 3, 3-6). evolution may hand in a draft edited
   * by the LLM from the day's report; the Kernel checks it and keeps it only
   * if it passes (newsViolations), otherwise stores the fixed-form version.
   * Either way the day gets exactly one news text, so the daily run never
   * stalls on the LLM (spec §11.4). Shown in the operator console only: the
   * public page keeps showing fact texts (design §7-1) until a human decides
   * to publish the newspaper.
   */
  dailyNews(day: string, draft: { text?: string | null; model?: string; used_tokens?: number; reason?: string } = {}) {
    if (typeof day !== "string" || !isWorldDay(day)) throw new GameError("INVALID_INPUT", "world day must be YYYY-MM-DD");
    const runId = `${this.world.id}:${day}:news`;
    const prev = one<{ status: string; result: string | null }>(this.sql, "SELECT status, result FROM daily_runs WHERE run_id = ?", runId);
    if (prev?.status === "completed" && prev.result) return { ...(JSON.parse(prev.result) as Json), replayed: true };
    const rep = one<{ result: string | null }>(this.sql, "SELECT result FROM daily_runs WHERE run_id = ? AND status = 'completed'", `${this.world.id}:${day}:report`);
    if (!rep?.result) throw new GameError("INVALID_ACTION", "the world report of the day is not done yet");
    const report = JSON.parse(rep.result) as { quiet: boolean; items: Array<{ text: string; replaced: string[] }>; text: string };
    const fixed = report.quiet ? "静かな一日だった。" : `${this.world.name}だより\n${report.text}`;
    const llmText = typeof draft.text === "string" ? draft.text.trim() : "";
    const violations = llmText ? this.newsViolations(llmText, report) : [];
    const accepted = !!llmText && violations.length === 0;
    const result = {
      run_id: runId,
      world_day: day,
      job: "news",
      source: accepted ? "llm" : "fixed",
      text: accepted ? llmText : fixed,
      model: typeof draft.model === "string" ? draft.model.slice(0, 64) : null,
      used_tokens: typeof draft.used_tokens === "number" && Number.isFinite(draft.used_tokens) ? Math.max(0, Math.round(draft.used_tokens)) : null,
      // why the fixed form was used: no draft (the reason evolution gave) or the checks the draft failed
      reason: accepted ? null : llmText ? `rejected: ${violations.join(", ")}` : typeof draft.reason === "string" ? draft.reason.slice(0, 120) : "no draft",
    };
    const nowIso = this.iso();
    this.sql.run(
      `INSERT INTO daily_runs (run_id, world_day, job, status, input_from_seq, input_to_seq, result, error, started_at, finished_at)
       VALUES (?, ?, 'news', 'completed', NULL, NULL, ?, NULL, ?, ?)
       ON CONFLICT(run_id) DO UPDATE SET status = 'completed', result = excluded.result, error = NULL, finished_at = excluded.finished_at`,
      runId,
      day,
      JSON.stringify(result),
      nowIso,
      nowIso,
    );
    return { ...result, replayed: false };
  }

  /**
   * Checks an LLM-edited newspaper against the day's report (spec §9.2: no
   * made-up events, no secrets, no players). Returns the names of the failed
   * rules; empty means accepted.
   */
  newsViolations(text: string, report: { items: Array<{ text: string; replaced: string[] }> }, maxChars = NEWS_MAX_CHARS): string[] {
    const v: string[] = [];
    if (text.length > maxChars) v.push("too_long");
    if (/https?:|<|>|```|\{|\}/.test(text)) v.push("markup");
    const source = report.items.flatMap((i) => [i.text, ...i.replaced]).join("\n");
    const secrets = [
      ...this.world.npcs.flatMap((n) => [...n.secrets, ...n.goals, ...n.fears]),
      ...this.world.facts.filter((f) => f.visibility === "secret").map((f) => f.text),
    ].filter((x) => x.length >= 6);
    if (secrets.some((x) => text.includes(x))) v.push("secret");
    // Names from the world that the report does not mention: the edit must not bring in people or places.
    const katakana = (x: string) => x.match(/[ァ-ヴー・]{3,}/g) ?? [];
    const names = new Set([...this.world.npcs.map((n) => n.name), ...this.world.locations.map((l) => l.name)].flatMap(katakana));
    const allowed = new Set([...katakana(source), ...katakana(this.world.name)]);
    if ([...names].some((n) => !allowed.has(n) && ![...allowed].some((a) => a.includes(n)) && text.includes(n))) v.push("name_not_in_report");
    // Players are never named (design §7-2).
    const players = [
      ...this.sql.all<{ n: string }>("SELECT display_name AS n FROM accounts"),
      ...this.sql.all<{ n: string }>("SELECT json_extract(value, '$.name') AS n FROM components WHERE component_type = 'profile'"),
    ]
      .map((r) => r.n)
      .filter((n): n is string => typeof n === "string" && n.length >= 2 && !source.includes(n));
    if (players.some((n) => text.includes(n))) v.push("player_name");
    return v;
  }

  /**
   * Operator console read model (read-only). Contains every fact and event,
   * including private/secret ones, so it must only be served behind operator
   * authentication. Excludes rng_seed, episode state and auth identities.
   */
  consoleSnapshot(limits: { events?: number; episodes?: number; plays?: number } = {}) {
    const count = (q: string, ...args: SqlValue[]) => one<{ n: number }>(this.sql, q, ...args)?.n ?? 0;
    const summaryOf = (payload: string) => {
      try {
        const p = JSON.parse(payload) as Json;
        return typeof p.summary === "string" ? p.summary : null;
      } catch {
        return null;
      }
    };
    return {
      world: { id: this.world.id, name: this.world.name, day: this.today(), kernel_version: KERNEL_VERSION },
      stats: {
        accounts: count("SELECT COUNT(*) AS n FROM accounts"),
        active_accounts: count("SELECT COUNT(*) AS n FROM accounts WHERE status = 'active'"),
        characters: count("SELECT COUNT(*) AS n FROM entities WHERE type = 'character'"),
        episodes_in_progress: count("SELECT COUNT(*) AS n FROM episodes WHERE status IN ('active', 'paused')"),
        episodes_completed: count("SELECT COUNT(*) AS n FROM episodes WHERE status = 'completed'"),
        episodes_today: count("SELECT COUNT(*) AS n FROM world_events WHERE type = 'episode.started' AND world_day = ?", this.today()),
        queued_feature_requests: count(`SELECT COUNT(*) AS n FROM feature_requests WHERE status = 'submitted' AND canonical_id IS NULL AND ${FEATURE_REQUEST_SQL}`),
      },
      scenarios: this.sql.all<{ id: string; version: number; status: string; registered_at: string; episodes: number; completed: number }>(
        `SELECT s.id, s.version, s.status, s.registered_at,
           (SELECT COUNT(*) FROM episodes e WHERE e.scenario_id = s.id AND e.scenario_version = s.version) AS episodes,
           (SELECT COUNT(*) FROM episodes e WHERE e.scenario_id = s.id AND e.scenario_version = s.version AND e.status = 'completed') AS completed
         FROM scenarios s ORDER BY s.id, s.version DESC`,
      ),
      facts: this.sql.all<{ id: string; text: string; status: string; visibility: string; established_at: string; superseded_by: string | null }>(
        "SELECT id, text, status, visibility, established_at, superseded_by FROM facts ORDER BY established_at DESC",
      ),
      episodes: this.sql.all<Record<string, unknown>>(
        `SELECT e.episode_id, e.scenario_id, e.scenario_version, e.status, e.phase, e.turn, e.outcome, e.resolution_id, e.summary,
           e.started_at, e.updated_at, e.completed_at, a.display_name AS account_name, e.account_id, c.name AS character_name,
           r.score AS rating
         FROM episodes e
         LEFT JOIN accounts a ON a.account_id = e.account_id
         LEFT JOIN entities c ON c.id = e.character_id
         LEFT JOIN ratings r ON r.episode_id = e.episode_id
         ORDER BY e.updated_at DESC LIMIT ?`,
        limits.episodes ?? 50,
      ),
      events: this.sql
        .all<{ seq: number; type: string; world_day: string; visibility: string; payload: string; created_at: string; account_name: string | null; character_name: string | null; episode_id: string | null }>(
          `SELECT w.seq, w.type, w.world_day, w.visibility, w.payload, w.created_at, w.episode_id,
             a.display_name AS account_name, c.name AS character_name
           FROM world_events w
           LEFT JOIN accounts a ON a.account_id = w.account_id
           LEFT JOIN entities c ON c.id = w.character_id
           ORDER BY w.seq DESC LIMIT ?`,
          limits.events ?? 100,
        )
        .map(({ payload, ...r }) => ({ ...r, summary: summaryOf(payload) })),
      accounts: this.sql.all<Record<string, unknown>>(
        `SELECT a.account_id, a.display_name, a.role, a.status, a.trust_level, a.created_at, c.balance AS credits
         FROM accounts a LEFT JOIN adventure_credits c ON c.account_id = a.account_id ORDER BY a.created_at DESC`,
      ),
      feature_requests: this.featureRequestQueue(),
      inquiries: this.inquirySummary(),
      daily_runs: this.sql
        .all<{ run_id: string; world_day: string; job: string; status: string; finished_at: string | null; result: string | null; error: string | null }>(
          "SELECT run_id, world_day, job, status, finished_at, result, error FROM daily_runs ORDER BY world_day DESC, job DESC LIMIT 48",
        ),
      // 4-5: the LLM scenario drafts with their check results (operator only; never registered)
      scenario_drafts: this.sql
        .all<{ result: string }>("SELECT result FROM daily_runs WHERE job = 'scenario_draft' AND status = 'completed' ORDER BY world_day DESC LIMIT 14")
        .map((r) => JSON.parse(r.result) as Record<string, unknown>),
      // 4-6: the weekly ensemble stories (Sundays only; accepted or rejected)
      ensembles: this.sql
        .all<{ result: string }>("SELECT result FROM daily_runs WHERE job = 'ensemble' AND status = 'completed' AND result NOT LIKE '%\"status\":\"not_due\"%' ORDER BY world_day DESC LIMIT 8")
        .map((r) => JSON.parse(r.result) as Record<string, unknown>),
      // 6-6: the daily triage drafts of feature requests (operator only; never change a request)
      triage_drafts: this.sql
        .all<{ result: string }>("SELECT result FROM daily_runs WHERE job = 'triage' AND status = 'completed' AND result NOT LIKE '%\"status\":\"quiet\"%' ORDER BY world_day DESC LIMIT 7")
        .map((r) => JSON.parse(r.result) as Record<string, unknown>),
      audit: this.auditLog(30),
      plays: this.playTimelines(limits.plays ?? 200),
    };
  }

  /**
   * Per-episode timelines for play metrics: start/completion times and the
   * time of every resolved action (timestamps only: no payloads, no secrets),
   * plus the player's optional rating comment (untrusted player text).
   */
  private playTimelines(limit: number) {
    const eps = this.sql.all<{
      episode_id: string; scenario_id: string; scenario_version: number; status: string; outcome: string | null; turn: number;
      started_at: string; completed_at: string | null; account_name: string | null; character_name: string | null;
      rating: number | null; rating_comment: string | null;
    }>(
      `SELECT e.episode_id, e.scenario_id, e.scenario_version, e.status, e.outcome, e.turn, e.started_at, e.completed_at,
         a.display_name AS account_name, c.name AS character_name, r.score AS rating, r.comment AS rating_comment
       FROM episodes e
       LEFT JOIN accounts a ON a.account_id = e.account_id
       LEFT JOIN entities c ON c.id = e.character_id
       LEFT JOIN ratings r ON r.episode_id = e.episode_id
       ORDER BY e.started_at DESC LIMIT ?`,
      limit,
    );
    if (eps.length === 0) return [];
    const actions = new Map<string, string[]>(eps.map((e) => [e.episode_id, []]));
    const rows = this.sql.all<{ episode_id: string; created_at: string }>(
      `SELECT w.episode_id, w.created_at FROM world_events w
       JOIN (SELECT episode_id FROM episodes ORDER BY started_at DESC LIMIT ?) e ON e.episode_id = w.episode_id
       WHERE w.type = 'episode.action_resolved'
       ORDER BY w.seq`,
      limit,
    );
    for (const r of rows) actions.get(r.episode_id)?.push(r.created_at);
    return eps.map((e) => ({ ...e, action_times: actions.get(e.episode_id) ?? [] }));
  }

  // ----------------------------------------------------------- dispatch

  /**
   * Entry point for Player MCP tools. `accountId` must come from verified
   * auth (OAuth props), never from tool input.
   */
  call(accountId: string, tool: string, rawInput: unknown): Json {
    const def = TOOL_BY_NAME.get(tool);
    if (!def) throw new GameError("NOT_FOUND", `unknown tool ${tool}`);
    const parsed = z.object(def.input).strict().safeParse(rawInput ?? {});
    if (!parsed.success)
      throw new GameError("INVALID_INPUT", "入力が不正です。", {
        issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      });
    this.checkRate(accountId);
    const input = parsed.data as Json;
    this.requireAccess(accountId, def.write ? "game:play" : "game:read");
    switch (tool) {
      case "get_my_account":
        return this.getMyAccount(accountId);
      case "list_characters":
        return this.listCharacters(accountId);
      case "create_character":
        return this.idempotent(accountId, tool, input, () => this.createCharacter(accountId, input));
      case "resume_game":
        return this.resumeGame(accountId, input.character_id as string | undefined);
      case "get_adventures":
        return this.getAdventures(accountId, String(input.character_id));
      case "start_adventure":
        return this.idempotent(accountId, tool, input, () =>
          this.startAdventure(accountId, String(input.character_id), String(input.adventure_id)),
        );
      case "observe":
        return this.observe(accountId, String(input.episode_id));
      case "inspect":
        return this.inspect(accountId, String(input.episode_id), String(input.target_id));
      case "get_actions":
        return this.getActions(accountId, String(input.episode_id));
      case "act":
        return this.act(accountId, input as unknown as ActInput);
      case "pause_adventure":
        return this.idempotent(accountId, tool, input, () => this.pauseAdventure(accountId, String(input.episode_id)));
      case "get_character":
        return { character: this.publicSheet(this.ownedCharacter(accountId, String(input.character_id))) };
      case "get_history":
        return this.getHistory(accountId, String(input.character_id), input.cursor as number | undefined, input.limit as number | undefined);
      case "get_play_budget":
        return { play_budget: this.playBudget(accountId) };
      case "get_rules":
        return this.getRules(input.topic as string | undefined);
      case "rate_adventure":
        return this.rateAdventure(accountId, input);
      default:
        throw new GameError("NOT_FOUND", `unknown tool ${tool}`);
    }
  }

  // ------------------------------------------------------- access control

  private checkRate(accountId: string) {
    const nowMs = this.now().getTime();
    const r = this.rate.get(accountId);
    if (!r || nowMs - r.windowStart >= 60_000) {
      this.rate.set(accountId, { windowStart: nowMs, count: 1 });
      return;
    }
    r.count++;
    if (r.count > this.rateLimit)
      throw new GameError("RATE_LIMITED", "短時間に呼び出しが多すぎます。", {
        retry_after: Math.ceil((r.windowStart + 60_000 - nowMs) / 1000),
      });
  }

  private mustAccount(accountId: string): AccountRow {
    const a = one<AccountRow>(this.sql, "SELECT * FROM accounts WHERE account_id = ?", accountId);
    if (!a) throw new GameError("AUTH_REQUIRED", "アカウントが見つかりません。");
    return a;
  }

  private activeRestrictions(accountId: string) {
    const nowIso = this.iso();
    return this.sql.all<{ id: string; scope: string; reason: string; expires_at: string | null }>(
      "SELECT id, scope, reason, expires_at FROM restrictions WHERE account_id = ? AND lifted_at IS NULL AND (expires_at IS NULL OR expires_at > ?)",
      accountId,
      nowIso,
    );
  }

  /** Checked on every call so suspensions/restrictions apply immediately (spec §15). */
  private requireAccess(accountId: string, scope: "game:read" | "game:play") {
    const a = this.mustAccount(accountId);
    if (a.status !== "active") throw new GameError("RESTRICTED", "アカウントは停止されています。", { status: a.status });
    const write = scope === "game:play";
    const r = this.activeRestrictions(accountId).find(
      (x) => x.scope === "all" || (write && (x.scope === "game:play" || x.scope === "read_only")),
    );
    if (r)
      throw new GameError("RESTRICTED", "この操作は制限されています。", {
        restriction: { scope: r.scope, reason: r.reason, expires_at: r.expires_at },
        appeal: "運営への問い合わせで異議申し立てができます。",
      });
  }

  // --------------------------------------------------------- idempotency

  private idempotent(accountId: string, tool: string, input: Json, fn: () => Json): Json {
    const { request_id, ...payload } = input;
    const key = String(request_id);
    const hash = payloadHash({ tool, payload });
    return this.sql.transaction(() => {
      const receipt = one<{ payload_hash: string; result: string; tool: string }>(
        this.sql,
        "SELECT payload_hash, result, tool FROM command_receipts WHERE account_id = ? AND idempotency_key = ?",
        accountId,
        key,
      );
      if (receipt) {
        if (receipt.payload_hash !== hash || receipt.tool !== tool)
          throw new GameError("IDEMPOTENCY_CONFLICT", "同じ request_id が別の内容で使われています。");
        return { ...(JSON.parse(receipt.result) as Json), replayed: true };
      }
      const result = fn();
      this.sql.run(
        "INSERT INTO command_receipts (account_id, idempotency_key, tool, payload_hash, result, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        accountId,
        key,
        tool,
        hash,
        JSON.stringify(result),
        this.iso(),
      );
      return result;
    });
  }

  // --------------------------------------------------------- credits

  private credits(accountId: string, persist: boolean): { balance: number; last_granted_day: string } {
    const today = this.today();
    let row = one<{ balance: number; last_granted_day: string }>(
      this.sql,
      "SELECT balance, last_granted_day FROM adventure_credits WHERE account_id = ?",
      accountId,
    );
    if (!row) {
      row = { balance: 1, last_granted_day: today };
      if (persist)
        this.sql.run("INSERT INTO adventure_credits (account_id, balance, last_granted_day) VALUES (?, 1, ?)", accountId, today);
      return row;
    }
    const days = daysBetween(row.last_granted_day, today);
    if (days > 0) {
      row = { balance: Math.min(MAX_CREDITS, row.balance + days), last_granted_day: today };
      if (persist)
        this.sql.run(
          "UPDATE adventure_credits SET balance = ?, last_granted_day = ?, version = version + 1 WHERE account_id = ?",
          row.balance,
          today,
          accountId,
        );
    }
    return row;
  }

  playBudget(accountId: string) {
    if (this.unlimitedAdventureAccountIds.has(accountId)) {
      return {
        unlimited_adventures: true,
        adventure_credits: null,
        max_credits: null,
        next_grant_at: null,
        world_day: this.today(),
        note: "このアカウントは冒険権を消費しません。参加可能な冒険を続けて開始できます。",
      };
    }
    const c = this.credits(accountId, false);
    return {
      unlimited_adventures: false,
      adventure_credits: c.balance,
      max_credits: MAX_CREDITS,
      next_grant_at: nextDayBoundary(this.now()),
      world_day: this.today(),
      note: "冒険権は日本時間午前4時に1回分付与され、最大3回分まで貯まります。再開・閲覧は消費しません。",
    };
  }

  // -------------------------------------------------------- characters

  private getMyAccount(accountId: string) {
    const a = this.mustAccount(accountId);
    return {
      account: {
        account_id: a.account_id,
        display_name: a.display_name,
        role: a.role,
        status: a.status,
        trust_level: a.trust_level,
        created_at: a.created_at,
      },
      restrictions: this.activeRestrictions(accountId),
      play_budget: this.playBudget(accountId),
      my_proposals: this.myProposals(accountId),
    };
  }

  private listCharacters(accountId: string) {
    const ids = this.sql.all<{ entity_id: string }>(
      `SELECT c.entity_id AS entity_id FROM components c JOIN entities e ON e.id = c.entity_id
       WHERE c.component_type = 'owner' AND json_extract(c.value, '$.account_id') = ? ORDER BY e.created_at, e.rowid`,
      accountId,
    );
    return {
      characters: ids.map(({ entity_id }) => {
        const c = this.loadCharacter(entity_id);
        const ep = this.openEpisode(entity_id);
        return {
          character_id: c.character_id,
          name: c.name,
          race: c.race,
          class: c.class,
          level: c.level,
          hp: `${c.hp}/${c.max_hp}`,
          active_episode_id: ep?.episode_id ?? null,
        };
      }),
      next_step: ids.length === 0 ? "create_character でキャラクターを作成してください。" : "resume_game で再開してください。",
    };
  }

  private createCharacter(accountId: string, input: Json) {
    const existing = this.listCharacters(accountId).characters;
    if (existing.length >= MAX_CHARACTERS_PER_ACCOUNT)
      throw new GameError("CONFLICT", `1アカウントで作れるキャラクターは${MAX_CHARACTERS_PER_ACCOUNT}人までです。`, {
        character_ids: existing.map((c) => c.character_id),
      });
    if (existing.length > 0 && !one(this.sql, "SELECT 1 AS x FROM episodes WHERE account_id = ? AND status = 'completed' LIMIT 1", accountId))
      throw new GameError("CONFLICT", "2人目のキャラクターは、1人目が冒険を1つ終えてから作れます。", { character_id: existing[0]?.character_id });
    const name = sanitizeName(String(input.name), 24);
    const race = this.world.races.find((r) => r.id === input.race);
    const cls = this.world.classes.find((c) => c.id === input.class);
    if (!race || !cls) throw new GameError("INVALID_INPUT", "種族または職業が不正です。");
    const sheet = buildCharacter({
      characterId: randomId("chr"),
      accountId,
      name,
      race,
      cls,
      background: sanitizeText(String(input.background ?? ""), 300),
      location: this.world.startLocation,
    });
    this.sql.run(
      "INSERT INTO entities (id, type, name, status, revision, created_at) VALUES (?, 'character', ?, 'alive', 0, ?)",
      sheet.character_id,
      sheet.name,
      this.iso(),
    );
    this.saveCharacter(sheet, true);
    const ev = this.emit({
      type: "character.created",
      accountId,
      characterId: sheet.character_id,
      visibility: "participants",
      payload: { summary: `${sheet.name}（${raceName(this.world, race.id)}の${cls.name}）が冒険者として登録された。` },
    });
    return {
      status: "created",
      character: this.publicSheet(sheet),
      event_ids: [ev],
      world_intro: this.world.intro,
      next_step: "get_adventures で冒険の候補を確認し、プレイヤーに選んでもらってください。",
    };
  }

  private loadCharacter(characterId: string): CharacterSheet {
    const rows = this.sql.all<{ component_type: string; value: string }>(
      "SELECT component_type, value FROM components WHERE entity_id = ?",
      characterId,
    );
    if (rows.length === 0) throw new GameError("NOT_FOUND", "キャラクターが見つかりません。");
    const c = Object.fromEntries(rows.map((r) => [r.component_type, JSON.parse(r.value)])) as Record<string, any>;
    const ent = one<{ revision: number }>(this.sql, "SELECT revision FROM entities WHERE id = ?", characterId);
    return {
      character_id: characterId,
      account_id: c.owner.account_id,
      name: c.profile.name,
      race: c.profile.race as Race,
      class: c.profile.class as ClassId,
      background: c.profile.background,
      abilities: c.abilities,
      trained_skills: c.skills.trained,
      spells: c.skills.spells,
      hp: c.vitals.hp,
      max_hp: c.vitals.max_hp,
      mp: c.vitals.mp,
      max_mp: c.vitals.max_mp,
      condition: c.vitals.condition,
      items: c.inventory.items,
      equipped: c.inventory.equipped,
      gold: c.wallet.gold,
      xp: c.progress.xp,
      level: c.progress.level,
      location: c.location.id,
      relations: c.relations,
      revision: ent?.revision ?? 0,
    };
  }

  private saveCharacter(c: CharacterSheet, insert = false) {
    const values: Record<(typeof COMPONENTS)[number], unknown> = {
      owner: { account_id: c.account_id },
      profile: { name: c.name, race: c.race, class: c.class, background: c.background },
      abilities: c.abilities,
      skills: { trained: c.trained_skills, spells: c.spells },
      vitals: { hp: c.hp, max_hp: c.max_hp, mp: c.mp, max_mp: c.max_mp, condition: c.condition },
      inventory: { items: c.items, equipped: c.equipped },
      wallet: { gold: c.gold },
      progress: { xp: c.xp, level: c.level },
      location: { id: c.location },
      relations: c.relations,
    };
    for (const type of COMPONENTS) {
      const parsed = ComponentSchemas[type].safeParse(values[type]);
      if (!parsed.success) throw new Error(`invariant violation in component ${type}: ${parsed.error.message}`);
      const json = JSON.stringify(parsed.data);
      if (json.length > 8192) throw new Error(`component ${type} too large`);
      if (insert)
        this.sql.run(
          "INSERT INTO components (entity_id, component_type, schema_version, value, revision) VALUES (?, ?, 1, ?, 0)",
          c.character_id,
          type,
          json,
        );
      else
        this.sql.run(
          "UPDATE components SET value = ?, revision = revision + 1 WHERE entity_id = ? AND component_type = ?",
          json,
          c.character_id,
          type,
        );
    }
    if (!insert) this.sql.run("UPDATE entities SET revision = revision + 1 WHERE id = ?", c.character_id);
  }

  private ownedCharacter(accountId: string, characterId: string): CharacterSheet {
    const c = this.loadCharacter(characterId);
    if (c.account_id !== accountId) throw new GameError("FORBIDDEN", "このキャラクターを操作する権限がありません。");
    return c;
  }

  private publicSheet(c: CharacterSheet) {
    const cls = this.world.classes.find((x) => x.id === c.class);
    return {
      character_id: c.character_id,
      name: c.name,
      race: c.race,
      race_name: raceName(this.world, c.race),
      class: c.class,
      class_name: cls?.name,
      background: c.background,
      level: c.level,
      xp: c.xp,
      hp: c.hp,
      max_hp: c.max_hp,
      mp: c.mp,
      max_mp: c.max_mp,
      condition: c.condition,
      abilities: c.abilities,
      skills: Object.keys(SKILL_NAMES).map((s) => ({
        id: s,
        name: SKILL_NAMES[s],
        modifier: skillModifier(c, s),
        trained: c.trained_skills.includes(s),
      })),
      spells: c.spells.map((s) => {
        const sp = this.spells.get(s);
        return { id: s, name: sp?.name, mp_cost: sp?.mpCost, description: sp?.description };
      }),
      items: Object.entries(c.items).map(([id, qty]) => ({ id, name: this.items.get(id)?.name ?? id, qty })),
      equipped: {
        weapon: this.items.get(c.equipped.weapon)?.name,
        armor: c.equipped.armor ? this.items.get(c.equipped.armor)?.name : undefined,
      },
      defense: defense(c, this.items, false),
      gold: c.gold,
      relations: Object.entries(c.relations).map(([npc, v]) => ({
        npc,
        name: this.world.npcs.find((n) => n.id === npc)?.name ?? npc,
        value: v,
      })),
      known_facts: this.sql.all<{ id: string; text: string }>(
        "SELECT f.id AS id, f.text AS text FROM knowledge k JOIN facts f ON f.id = k.fact_id WHERE k.character_id = ?",
        c.character_id,
      ),
    };
  }

  // ---------------------------------------------------------- adventures

  /** One adventure at a time per account, whichever character is playing it. */
  private accountOpenEpisode(accountId: string): EpisodeRow | undefined {
    return one<EpisodeRow>(
      this.sql,
      "SELECT * FROM episodes WHERE account_id = ? AND status IN ('active', 'paused') ORDER BY started_at DESC LIMIT 1",
      accountId,
    );
  }

  private openEpisode(characterId: string): EpisodeRow | undefined {
    return one<EpisodeRow>(
      this.sql,
      "SELECT * FROM episodes WHERE character_id = ? AND status IN ('active', 'paused') ORDER BY started_at DESC LIMIT 1",
      characterId,
    );
  }

  private latestScenario(id: string): CompiledScenario | undefined {
    let best: CompiledScenario | undefined;
    for (const s of this.scenarios.values()) if (s.id === id && (!best || s.version > best.version)) best = s;
    return best;
  }

  private scenarioFor(ep: EpisodeRow): CompiledScenario {
    const s = this.scenarios.get(`${ep.scenario_id}@${ep.scenario_version}`);
    if (s) return s;
    // Fallback to the registered compiled artifact (old versions stay playable).
    const row = one<{ compiled: string }>(
      this.sql,
      "SELECT compiled FROM scenarios WHERE id = ? AND version = ?",
      ep.scenario_id,
      ep.scenario_version,
    );
    if (!row) throw new GameError("TEMPORARY_UNAVAILABLE", "シナリオ定義が見つかりません。");
    const parsed = JSON.parse(row.compiled) as CompiledScenario;
    this.scenarios.set(`${parsed.id}@${parsed.version}`, parsed);
    return parsed;
  }

  private factEstablished(id: string): boolean {
    return !!one(this.sql, "SELECT 1 FROM facts WHERE id = ? AND status = 'established'", id);
  }

  private entityStatus(id: string): string | undefined {
    return one<{ status: string }>(this.sql, "SELECT status FROM entities WHERE id = ?", id)?.status;
  }

  private dependencyOk(dep: { entity: string; predicate: string }): boolean {
    const st = this.entityStatus(dep.entity);
    if (dep.predicate === "alive") return st === "alive";
    return st === "alive" || st === "present";
  }

  private scenarioDecidedByWorld(s: CompiledScenario): boolean {
    return s.eligibility.forbidsFacts.some((fact) => this.factEstablished(fact));
  }

  private eligibility(c: CharacterSheet, s: CompiledScenario): { available: boolean; reason?: string } {
    if (c.level < s.eligibility.minLevel) return { available: false, reason: `レベル${s.eligibility.minLevel}以上が必要` };
    for (const f of s.eligibility.requiresFacts) if (!this.factEstablished(f)) return { available: false, reason: "前提となる出来事が起きていない" };
    const any = s.eligibility.requiresAnyFacts;
    if (any && !any.some((f) => this.factEstablished(f))) return { available: false, reason: "前提となる出来事が起きていない" };
    if (this.scenarioDecidedByWorld(s)) return { available: false, reason: "世界の状況が変わり、この事件は既に決着している" };
    for (const d of s.dependencies) if (!this.dependencyOk(d)) return { available: false, reason: "関係者が不在のため、この事件は成立しない" };
    if (s.uniqueness !== "repeatable") {
      const done = one(
        this.sql,
        `SELECT 1 FROM episodes WHERE scenario_id = ? AND status = 'completed' AND outcome IN ('success', 'partial')${
          s.uniqueness === "unique_per_character" ? " AND character_id = ?" : ""
        } LIMIT 1`,
        ...(s.uniqueness === "unique_per_character" ? [s.id, c.character_id] : [s.id]),
      );
      if (done) return { available: false, reason: "既に決着した冒険" };
    }
    return { available: true };
  }

  private getAdventures(accountId: string, characterId: string) {
    const c = this.ownedCharacter(accountId, characterId);
    const open = this.accountOpenEpisode(accountId);
    const openByOther = open && open.character_id !== characterId ? open : undefined;
    const latest = new Map<string, CompiledScenario>();
    for (const s of this.scenarios.values()) {
      const cur = latest.get(s.id);
      if (!cur || s.version > cur.version) latest.set(s.id, s);
    }
    const adventures = [...latest.values()].map((s) => {
      const e = this.eligibility(c, s);
      return {
        adventure_id: s.id,
        title: s.title,
        kind: s.kind,
        difficulty: s.difficulty,
        target_turns: s.targetTurns,
        hook: s.hook,
        summary: s.publicSummary,
        available: e.available,
        unavailable_reason: e.reason,
      };
    });
    const budget = this.playBudget(accountId);
    return {
      adventures,
      play_budget: budget,
      active_episode_id: open?.episode_id ?? null,
      active_character_id: open?.character_id ?? null,
      next_step: openByOther
        ? `別のキャラクター（${this.loadCharacter(openByOther.character_id).name}）の冒険が進行中です。同時に進行できる冒険はアカウントで1つです。resume_game でそのキャラクターの冒険を再開するか、撤退してから始めてください。`
        : open
        ? "進行中の冒険があります。resume_game で再開してください（新しい冒険は開始できません）。"
        : adventures.some((a) => a.available)
          ? budget.unlimited_adventures || (budget.adventure_credits ?? 0) > 0
            ? "プレイヤーに冒険を選んでもらい、start_adventure を呼んでください。"
            : "冒険権がありません。次回付与時刻を案内してください。"
          : "現在参加できる冒険がありません。休息して次回の候補を待つよう案内してください。",
    };
  }

  private introduction(s: CompiledScenario, st: EpisodeState) {
    const visit = st.visit ?? 1;
    const script = visit % 2 === 0 && s.evenVisit ? s.evenVisit : s;
    const greeting = visit === 1 ? "" : visit === 2
      ? "受付台に、前にも引き受けた依頼が載っている。"
      : "受付に顔を出すなり、見慣れた依頼書が差し出された。「この道なら、もうお馴染みですね」";
    return { hook: greeting + script.hook, gmNotes: script.gmNotes };
  }

  private startAdventure(accountId: string, characterId: string, adventureId: string) {
    const c = this.ownedCharacter(accountId, characterId);
    const open = this.accountOpenEpisode(accountId);
    if (open)
      throw new GameError("CONFLICT", "進行中の冒険があります。同時に進行できる冒険はアカウントで1つです。", {
        episode_id: open.episode_id,
        character_id: open.character_id,
      });
    const s = this.latestScenario(adventureId);
    if (!s) throw new GameError("NOT_FOUND", "冒険が見つかりません。");
    const e = this.eligibility(c, s);
    if (!e.available) throw new GameError("INVALID_ACTION", `この冒険は開始できません: ${e.reason}`);
    let creditsRemaining: number | null = null;
    if (!this.unlimitedAdventureAccountIds.has(accountId)) {
      const credits = this.credits(accountId, true);
      if (credits.balance < 1)
        throw new GameError("NO_ADVENTURE_CREDIT", "冒険権がありません。", { next_grant_at: nextDayBoundary(this.now()) });
      creditsRemaining = credits.balance - 1;
      this.sql.run("UPDATE adventure_credits SET balance = balance - 1, version = version + 1 WHERE account_id = ?", accountId);
    }
    if (c.condition === "down") c.condition = "wounded";
    if (c.hp < 1) c.hp = 1;

    const episodeId = randomId("ep");
    const st = initialState(s);
    // Count accepted jobs across revisions, including withdrawals. Persist the
    // encounter at start so resuming never consults later history.
    const previous = s.uniqueness === "repeatable"
      ? one<{ n: number }>(this.sql,
          "SELECT COUNT(*) AS n FROM episodes WHERE character_id = ? AND scenario_id = ?",
          characterId, s.id)!.n
      : 0;
    if (previous) st.visit = previous + 1;
    const { hook, gmNotes } = this.introduction(s, st);
    if (st.visit && st.visit % 2 === 0 && s.evenVisit) st.flags.push("even_visit");
    const refs = [...new Set([...worldFactRefs(s), ...this.variantFacts])];
    if (refs.length) st.worldFacts = this.establishedAmong(refs);
    const seed = this.seedSource();
    const dice = new DiceStream(seed, 0);
    const out = emptyOutput();
    const host = this.host(c, st, s, dice, 0);
    applyEffects(s, st, host, currentNode(s, st).onEnter, out);
    const nowIso = this.iso();
    this.sql.run(
      `INSERT INTO episodes (episode_id, character_id, account_id, scenario_id, scenario_version, scenario_digest, status, phase, turn, state, rng_seed, rule_versions, started_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'active', 'intro', 0, ?, ?, ?, ?, ?)`,
      episodeId,
      characterId,
      accountId,
      s.id,
      s.version,
      s.digest,
      JSON.stringify(st),
      seed,
      JSON.stringify({ ...s.ruleVersions, rules: RULES_VERSION, kernel: KERNEL_VERSION }),
      nowIso,
      nowIso,
    );
    for (const d of s.dependencies)
      this.sql.run(
        "INSERT INTO dependencies (episode_id, entity_id, predicate, expected_value) VALUES (?, ?, ?, 'true')",
        episodeId,
        d.entity,
        d.predicate,
      );
    this.saveCharacter(c);
    const ev = this.emit({
      type: "episode.started",
      accountId,
      characterId,
      episodeId,
      visibility: "participants",
      payload: { scenario: `${s.id}@${s.version}`, summary: `${c.name}は冒険「${s.title}」に出発した。` },
    });
    return {
      status: "started",
      event_ids: [ev],
      hook,
      credits_remaining: creditsRemaining,
      ...this.sceneView(c, s, st, episodeId, 0, "active", seed),
      narration_guidance: `導入を短く描写し（${hook.slice(0, 40)}…）、プレイヤーに最初の行動を尋ねる。${gmNotes ?? ""}`,
    };
  }

  private loadEpisode(accountId: string, episodeId: string): EpisodeRow {
    const ep = one<EpisodeRow>(this.sql, "SELECT * FROM episodes WHERE episode_id = ?", episodeId);
    if (!ep) throw new GameError("NOT_FOUND", "エピソードが見つかりません。");
    if (ep.account_id !== accountId) throw new GameError("FORBIDDEN", "このエピソードを操作する権限がありません。");
    return ep;
  }

  private sceneView(c: CharacterSheet, s: CompiledScenario, st: EpisodeState, episodeId: string, turn: number, status: string, seed: string) {
    const hostR = this.readHost(c, turn);
    const node = currentNode(s, st);
    // Stable across turns and resumes, independent of the action dice stream.
    const variants = node.descriptionVariants;
    const choice = variants ? hash53(`scene:${seed}:${node.id}`) % (variants.length + 1) : 0;
    const location = this.world.locations.find((l) => l.id === node.location);
    return {
      episode_id: episodeId,
      adventure: { id: s.id, title: s.title },
      episode_status: status,
      turn,
      expected_turn: turn,
      scene: {
        node: node.id,
        name: node.name,
        location: location?.name ?? node.location,
        description: variants?.[choice - 1] ?? node.description,
        targets: visibleTargets(s, st, hostR).map((t) => ({ id: t.id, name: t.name, kind: t.kind, description: t.description })),
        exits: availableExits(s, st, hostR).map((x) => ({ to: x.to, label: x.label, open: x.open })),
        ...this.locationChanges(node.location, s, st),
      },
      combat: st.combat.active
        ? {
            active: true,
            enemies: Object.entries(st.combat.enemies).map(([id, e]) => ({
              id,
              name: s.enemies.find((x) => x.id === id)?.name ?? id,
              hp: e.hp,
              max_hp: e.maxHp,
            })),
          }
        : { active: false, enemies: [] },
      objectives: objectiveStatus(s, st, hostR).map((o) => ({ text: o.text, required: o.required, done: o.done })),
      known_clues: st.clues.map((id) => ({ id, text: s.clues.find((x) => x.id === id)?.text ?? id })),
      character: { name: c.name, hp: c.hp, max_hp: c.max_hp, mp: c.mp, max_mp: c.max_mp, condition: c.condition },
      progress: {
        turn,
        story_turn: turn - (st.freeActions ?? 0),
        target_turns: s.targetTurns,
        max_turns: s.maxTurns,
        phase: phaseFor(turn - (st.freeActions ?? 0), s.targetTurns, status),
        episode_complete: status === "completed",
      },
    };
  }

  private observe(accountId: string, episodeId: string) {
    const ep = this.loadEpisode(accountId, episodeId);
    const s = this.scenarioFor(ep);
    const st = parseEpisodeState(ep.state);
    const c = this.loadCharacter(ep.character_id);
    const view = this.sceneView(c, s, st, ep.episode_id, ep.turn, ep.status, ep.rng_seed);
    if (ep.status === "completed")
      return { ...view, conclusion: { outcome: ep.outcome, summary: ep.summary }, narration_guidance: "この冒険は終了している。結果を振り返り、次の冒険は get_adventures で確認する。" };
    return { ...view, narration_guidance: this.guidance(s, st, c, ep.turn) };
  }

  private guidance(s: CompiledScenario, st: EpisodeState, c: CharacterSheet, turn: number): string {
    const parts: string[] = [];
    if (st.combat.active) parts.push("戦闘中。敵の様子とHPを簡潔に描写し、プレイヤーの次の行動を尋ねる。");
    if (c.hp <= Math.ceil(c.max_hp / 3)) parts.push("キャラクターは深手を負っている。撤退や回復の選択肢があることを示してよい。");
    if (turn >= s.targetTurns) parts.push("物語は終盤。決着に向けた選択を促す。");
    else if (turn >= Math.floor(s.targetTurns * 0.6)) parts.push("中盤を過ぎた。得た手がかりを整理する機会を与える。");
    parts.push("未確認の情報は断定しない。判定結果を変えない。");
    return parts.join(" ");
  }

  private inspect(accountId: string, episodeId: string, targetId: string) {
    const ep = this.loadEpisode(accountId, episodeId);
    const s = this.scenarioFor(ep);
    const st = parseEpisodeState(ep.state);
    const c = this.loadCharacter(ep.character_id);
    const target = visibleTargets(s, st, this.readHost(c, ep.turn)).find((t) => t.id === targetId);
    if (target) {
      const npc = this.npcView(target.entity, this.variantContext(s, st));
      return {
        kind: "target",
        id: target.id,
        name: target.name,
        description: target.description,
        public_profile: npc?.publicProfile,
        relation: npc ? (c.relations[npc.id] ?? 0) : undefined,
        hint: "新しい情報を得るにはプレイヤーの行動を act（investigate / talk / attempt）で送る。",
      };
    }
    const clue = st.clues.includes(targetId) ? s.clues.find((x) => x.id === targetId) : undefined;
    if (clue) return { kind: "clue", id: clue.id, text: clue.text };
    if (c.items[targetId]) {
      const it = this.items.get(targetId);
      return { kind: "item", id: targetId, name: it?.name, description: it?.description, qty: c.items[targetId] };
    }
    throw new GameError("NOT_FOUND", "その対象は見えていないか、まだ知らない。", { hint: "observe で見えている対象を確認する。" });
  }

  private getActions(accountId: string, episodeId: string) {
    const ep = this.loadEpisode(accountId, episodeId);
    if (ep.status === "completed") return { episode_id: episodeId, actions: [], note: "冒険は終了しています。" };
    const s = this.scenarioFor(ep);
    const st = parseEpisodeState(ep.state);
    const c = this.loadCharacter(ep.character_id);
    return {
      episode_id: episodeId,
      turn: ep.turn,
      expected_turn: ep.turn,
      ...this.actionCatalog(s, st, c, ep.turn),
      gm_note:
        "これはGM用の資料。プレイヤーに行動や選択肢の一覧を見せない。ゲーム内の台詞と行動は act に変換する（持ち物・状況・ルールの確認は act にしない）。affordances は場面が反応する仕掛けで、プレイヤーの自由な行動がそれに近ければ対応付け、近くなければ attempt で送る。",
    };
  }

  /**
   * Action catalog for the GM. `actions` are the verbs; `affordances` are
   * GM-only knowledge of what this scene can react to. Neither is meant to be
   * shown to the player as a menu.
   */
  private actionCatalog(s: CompiledScenario, st: EpisodeState, c: CharacterSheet, turn: number) {
    const hostR = this.readHost(c, turn);
    const targets = visibleTargets(s, st, hostR).filter((t) => t.kind !== "enemy");
    const triggers = eligibleTriggers(s, st, hostR);
    const items = Object.keys(c.items).map((id) => ({ id, name: this.items.get(id)?.name ?? id }));
    const targetList = targets.map((t) => ({ id: t.id, name: t.name, kind: t.kind }));
    const enemies = Object.keys(st.combat.enemies).map((id) => ({ id, name: s.enemies.find((e) => e.id === id)?.name }));
    const actions: Json[] = [];
    actions.push({
      action_id: "attempt",
      description:
        "どんな行動でも送れる汎用の行動。プレイヤーの意図を intent に書き、最も自然な技能を skill に、対象があれば target_id に入れる。場面に仕掛けがあればそれが反応し、なければサーバーが判定だけ行い、描写は narrative_license の範囲で自由。判定不要な行動は skill を省略。戦闘中に敵を target_id にすると即興の攻撃になる。",
      parameters: {
        intent: "自由記述（必須ではないが推奨）",
        skill: Object.keys(SKILL_NAMES).map((k) => ({ id: k, name: SKILL_NAMES[k], modifier: skillModifier(c, k) })),
        target_id: st.combat.active ? [...enemies, ...targetList] : targetList,
        difficulty: Object.entries(DIFFICULTY).map(([id, dc]) => ({ id, dc, ...(dc > 0 ? { label: difficultyLabel(dc) } : {}) })),
      },
    });
    const npcs = targets.filter((t) => t.kind === "npc");
    if (npcs.length)
      actions.push({
        action_id: "talk",
        description: "人物との会話（雑談・質問・交渉すべて）。approach は話し方（既定 friendly）、topic に話題や台詞の要旨。",
        parameters: { target_id: npcs.map((t) => ({ id: t.id, name: t.name })), approach: [...APPROACHES], topic: "自由記述" },
      });
    if (st.combat.active) {
      actions.push({ action_id: "attack", description: "装備中の武器で攻撃する", parameters: { target_id: enemies } });
      actions.push({ action_id: "defend", description: "身を守る（このラウンドの防御+4）", parameters: {} });
      actions.push({ action_id: "flee", description: "戦闘から逃げる（軽業 難易度12）", parameters: {} });
    } else {
      const exits = availableExits(s, st, hostR);
      if (exits.length)
        actions.push({ action_id: "move", description: "別の場所へ移動する", parameters: { to: exits.map((x) => ({ id: x.to, label: x.label, open: x.open })) } });
      if (targets.length) actions.push({ action_id: "investigate", description: "対象を詳しく調べる", parameters: { target_id: targetList } });
    }
    const spells = c.spells
      .map((id) => this.spells.get(id))
      .filter((sp): sp is SpellDef => !!sp && sp.mpCost <= c.mp && (st.combat.active || sp.kind !== "attack"));
    if (spells.length)
      actions.push({
        action_id: "cast",
        description: "呪文を唱える（MP消費）",
        parameters: { spell_id: spells.map((sp) => ({ id: sp.id, name: sp.name, mp_cost: sp.mpCost, kind: sp.kind })), ...(st.combat.active ? { target_id: enemies } : {}) },
      });
    if (items.length) actions.push({ action_id: "use_item", description: "所持品を使う（対象を指定できる）", parameters: { item_id: items, target_id: "任意" } });
    if (triggers.some((t) => t.action === "interact"))
      actions.push({ action_id: "interact", description: "affordances にある場面固有の行動（target_id と option_id）", parameters: {} });
    actions.push({
      action_id: "inquire",
      description:
        "世界にまだ定義のないもの（地図にない場所、知られていない由来、名前だけの人物や生き物）を調べようとしたときに使う。答えは返らず、調べたいという声として記録される。場面の対象で調べられるものは investigate / attempt を使う。",
      parameters: { subject: "調べたい対象（80字まで、例: 北の山脈の向こう）", kind: [...INQUIRY_KINDS] },
    });
    actions.push({
      action_id: "propose",
      description:
        "いまの行動では表せない、続く仕組み（生き物を仲間にして連れ歩く、道具を作る、新しい呪文を編み出す等）をプレイヤー本人が望んだときに使う。まず attempt でその場で試せる範囲を遊ばせ、それでも本人が望むときだけ。機能の提案として運営に記録され、プレイ中には何も得られない。",
      parameters: { wish: "本人の言葉での望み（200字まで、例: 森のスライムを飼いならして連れて歩きたい）", kind: [...PROPOSAL_KINDS] },
    });
    actions.push({ action_id: "withdraw", description: "冒険から撤退して決着とする（冒険権は戻らない）", parameters: {} });

    const affordances = triggers
      .filter((t) => t.action === "interact" || t.action === "attempt" || (t.action === "talk" && t.check))
      .filter((t) => !st.combat.active || t.action !== "attempt")
      .map((t) => {
        const checks = (t.accepts ?? (t.check ? [t.check] : [])).map((x) => checkPreview(c, x.skill, x.difficulty));
        const roll = checks.length ? { checks, failure_cost: failureCost(t.onFailure) } : {};
        if (t.action === "talk") return { via: "talk", target_id: t.target, ...(t.approach ? { approach: t.approach } : {}), idea: t.gmHint ?? "この人物との会話の山場", ...roll };
        return t.action === "interact"
          ? { via: "interact", target_id: t.target, option_id: t.option, idea: t.label, ...roll }
          : {
              via: "attempt",
              target_id: t.target,
              idea: t.gmHint ?? t.label ?? "この対象への工夫した働きかけ",
              skills: t.accepts?.map((x) => x.skill),
              ...roll,
            };
      });
    return { actions, affordances };
  }

  private pickHint(s: CompiledScenario, st: EpisodeState, c: CharacterSheet, turn: number) {
    const hostR = this.readHost(c, turn);
    const open = (s.hints ?? []).filter((h) => (!h.when || evalCond(h.when, st, hostR)) && !(h.until && evalCond(h.until, st, hostR)));
    if (open.length === 0) return undefined;
    const given = st.hintsGiven ?? [];
    return open.find((h) => !given.includes(h.id)) ?? open.sort((a, b) => given.indexOf(a.id) - given.indexOf(b.id))[0];
  }

  // ------------------------------------------------------------------ act

  private act(accountId: string, input: ActInput): Json {
    const { request_id, ...payload } = input;
    const hash = payloadHash({ tool: "act", payload });
    const unsupported: { error?: GameError } = {};
    const result = this.sql.transaction(() => {
      const receipt = one<{ payload_hash: string; result: string; tool: string }>(
        this.sql,
        "SELECT payload_hash, result, tool FROM command_receipts WHERE account_id = ? AND idempotency_key = ?",
        accountId,
        request_id,
      );
      if (receipt) {
        if (receipt.payload_hash !== hash || receipt.tool !== "act")
          throw new GameError("IDEMPOTENCY_CONFLICT", "同じ request_id が別の内容で使われています。");
        return { ...(JSON.parse(receipt.result) as Json), replayed: true };
      }
      let res: Json;
      try {
        res = this.resolveAct(accountId, input);
      } catch (e) {
        if (e instanceof GameError && e.code === "UNSUPPORTED_ACTION") {
          unsupported.error = e;
          return undefined;
        }
        throw e;
      }
      this.sql.run(
        "INSERT INTO command_receipts (account_id, idempotency_key, tool, payload_hash, result, created_at) VALUES (?, ?, 'act', ?, ?, ?)",
        accountId,
        request_id,
        hash,
        JSON.stringify(res),
        this.iso(),
      );
      return res;
    });
    if (unsupported.error) {
      const recorded = this.recordFeatureRequest(accountId, input);
      throw new GameError("UNSUPPORTED_ACTION", unsupported.error.message, { ...unsupported.error.details, feature_request: recorded });
    }
    return result as Json;
  }

  /** R-LLM-06: unsupported actions are recorded for the daily cycle, never generated synchronously. */
  private recordFeatureRequest(accountId: string, input: ActInput) {
    return this.sql.transaction(() => {
      const today = this.today();
      const n = one<{ n: number }>(
        this.sql,
        `SELECT COUNT(*) AS n FROM feature_requests WHERE account_id = ? AND world_day = ? AND ${FEATURE_REQUEST_SQL}`,
        accountId,
        today,
      )?.n ?? 0;
      if (n >= 1) return { recorded: false, reason: "機能提案は1日1件までです（本日分は記録済み）。" };
      const id = randomId("frq");
      this.sql.run(
        "INSERT INTO feature_requests (id, account_id, episode_id, world_day, structured_intent, status, created_at) VALUES (?, ?, ?, ?, ?, 'submitted', ?)",
        id,
        accountId,
        input.episode_id,
        today,
        JSON.stringify({ action_id: input.action_id, parameters: input.parameters ?? {} }),
        this.iso(),
      );
      return { recorded: true, id, note: "日次処理で検討されます。採用は保証されません。" };
    });
  }

  private resolveAct(accountId: string, input: ActInput): Json {
    const ep = this.loadEpisode(accountId, input.episode_id);
    if (ep.status === "completed") throw new GameError("INVALID_ACTION", "この冒険は既に終了しています。", { outcome: ep.outcome });
    if (input.expected_turn !== ep.turn)
      throw new GameError("STALE_STATE", "ターンが一致しません。最新の状態を取得してください。", { current_turn: ep.turn });
    const s = this.scenarioFor(ep);
    const st = parseEpisodeState(ep.state);
    const c = this.ownedCharacter(accountId, ep.character_id);
    const turn = ep.turn + 1;
    const dice = new DiceStream(ep.rng_seed, turn);
    const host = this.host(c, st, s, dice, turn);
    const params = input.parameters ?? {};
    const actionId = input.action_id as ActionId;
    const resumed = ep.status === "paused";

    // Dependency check before the next operation (spec §7.2).
    const lost = this.sql
      .all<{ entity_id: string; predicate: string }>("SELECT entity_id, predicate FROM dependencies WHERE episode_id = ?", ep.episode_id)
      .filter((d) => !this.dependencyOk({ entity: d.entity_id, predicate: d.predicate }));
    // Use current world eligibility even when this episode still runs on an older scenario version.
    const currentScenario = this.latestScenario(ep.scenario_id) ?? s;
    const decidedByWorld = this.scenarioDecidedByWorld(currentScenario);
    if (lost.length > 0 || decidedByWorld) {
      const fb = s.fallbackPolicy.find((f) => f.when === "dependency_lost");
      if (fb?.mode === "conclude" && fb.resolution && (decidedByWorld || actionId !== "withdraw")) {
        const res = s.resolutions.find((r) => r.id === fb.resolution);
        if (res) {
          const out = emptyOutput();
          out.texts.push(decidedByWorld
            ? "あなたが調査している間に、この事件はすでに決着した。"
            : "状況が変わった。この冒険の前提となる人物や物事が失われている。");
          if (!decidedByWorld && fb.followup === "daily_request") this.insertReplanRequest(accountId, ep, lost.map((l) => l.entity_id));
          return this.finishAct({ ep, s, st, c, dice, turn, actionId, params, out, check: [], combatLog: [], resolution: res, reason: "dependency_lost" });
        }
      }
      if (actionId !== "withdraw")
        throw new GameError("NEEDS_REPLAN", "冒険の前提が失われました。撤退（withdraw）を選べます。", { lost: lost.map((l) => l.entity_id) });
    }

    if (!ACTION_IDS.includes(actionId))
      throw new GameError("UNSUPPORTED_ACTION", `行動 ${input.action_id} は未実装です。`, {
        alternatives: ["attempt"],
        hint: "自由な行動は action_id=attempt（skill と intent）で送る。",
      });

    const out = emptyOutput();
    const checks: Json[] = [];
    const combatLog: Json[] = [];
    const combat: CombatExtra = {};
    const hostR = this.readHost(c, ep.turn);
    const targets = visibleTargets(s, st, hostR);
    const findTarget = (id: string | undefined) => {
      const t = targets.find((x) => x.id === id && x.kind !== "enemy");
      if (!t) throw new GameError("INVALID_ACTION", "その対象はここにはいない、または見えていない。", { visible_targets: targets.filter((x) => x.kind !== "enemy").map((x) => x.id) });
      return t;
    };
    const combatOnly = ["attack", "defend", "flee"].includes(actionId);
    if (combatOnly && !st.combat.active) throw new GameError("INVALID_ACTION", "戦闘中ではありません。");
    if (st.combat.active && ["move", "investigate"].includes(actionId))
      throw new GameError("INVALID_ACTION", "戦闘中はその行動を取れません。attack / cast / defend / flee / use_item / talk / withdraw を選んでください。");

    let license: (typeof LICENSE)[keyof typeof LICENSE] = LICENSE.embellish;
    let improvised: Json | undefined;
    let npcReaction: Json | undefined;
    let free = false;
    const runTrigger = (t: Trigger, skill?: string) => {
      if (t.text) out.texts.push(t.text);
      applyEffects(s, st, host, t.effects, out);
      const check = t.accepts ? (t.accepts.find((a) => a.skill === skill) ?? t.accepts[0]) : t.check;
      if (check) {
        const r = this.skillCheck(c, check.skill, check.difficulty, dice);
        checks.push(r);
        if (r.outcome === "success") {
          if (t.successText) out.texts.push(t.successText);
          applyEffects(s, st, host, t.onSuccess, out);
        } else {
          if (t.failureText) out.texts.push(t.failureText);
          applyEffects(s, st, host, t.onFailure, out);
        }
      }
      if (!st.usedTriggers.includes(t.id)) st.usedTriggers.push(t.id);
    };
    const triggers = eligibleTriggers(s, st, hostR);

    switch (actionId) {
      case "move": {
        const exit = availableExits(s, st, hostR).find((x) => x.to === params.to);
        if (!exit) throw new GameError("INVALID_ACTION", "その方向には移動できない。", { exits: availableExits(s, st, hostR).map((x) => x.to) });
        if (!exit.open) throw new GameError("INVALID_ACTION", exit.lockedText ?? "今はそこへ進めない。", { locked: true });
        applyEffects(s, st, host, [{ op: "move_to", node: exit.to }], out);
        out.texts.unshift(`${exit.label}。`);
        const trig = triggers.find((t) => t.action === "move" && t.target === exit.to);
        if (trig) runTrigger(trig);
        break;
      }
      case "investigate": {
        const target = findTarget(params.target_id);
        const trig = triggers.find((t) => t.action === "investigate" && t.target === target.id);
        if (trig) runTrigger(trig);
        else out.texts.push(`${target.name}を調べたが、新しい発見はなかった。${target.description}`);
        break;
      }
      case "talk": {
        const target = findTarget(params.target_id);
        if (target.kind !== "npc") throw new GameError("INVALID_ACTION", "話しかけられる相手ではない。");
        const approach = params.approach ?? "friendly";
        if (!(APPROACHES as readonly string[]).includes(approach))
          throw new GameError("INVALID_INPUT", "approach は friendly / persuade / intimidate / deceive のいずれか。");
        const trig =
          triggers.find((t) => t.action === "talk" && t.target === target.id && t.approach === approach) ??
          triggers.find((t) => t.action === "talk" && t.target === target.id && !t.approach);
        if (trig) runTrigger(trig);
        else {
          npcReaction = this.npcReaction(c, target, turn, this.variantContext(s, st));
          license = LICENSE.free;
          free = true;
        }
        break;
      }
      case "attempt": {
        const skill = params.skill;
        if (skill !== undefined && !SKILL_NAMES[skill])
          throw new GameError("INVALID_INPUT", "skill が不正です。", { skills: Object.keys(SKILL_NAMES) });
        const targetId = params.target_id;
        // Improvised combat move against an enemy (throwing a chair, a shield bash, ...).
        if (st.combat.active && targetId && st.combat.enemies[targetId]) {
          const sk = skill ?? "athletics";
          combatLog.push(
            this.playerAttack(c, s, st, targetId, dice, out, { ability: SKILL_ABILITY[sk] ?? "str", damage: "1d6", label: "即興の一手", bonus: proficiency(c) }),
          );
          improvised = { intent: params.intent, skill: sk, kind: "combat" };
          break;
        }
        const target = targetId ? findTarget(targetId) : undefined;
        let trig: Trigger | undefined;
        if (target && skill) {
          trig =
            triggers.find((t) => t.action === "attempt" && t.target === target.id && t.accepts?.some((a) => a.skill === skill)) ??
            (target.kind === "npc" && SOCIAL_APPROACH[skill]
              ? (triggers.find((t) => t.action === "talk" && t.target === target.id && t.approach === SOCIAL_APPROACH[skill] && (!t.check || t.check.skill === skill)) ??
                triggers.find((t) => t.action === "talk" && t.target === target.id && !t.approach && t.check?.skill === skill))
              : undefined) ??
            (target.kind !== "npc" && INVESTIGATIVE.has(skill)
              ? triggers.find((t) => t.action === "investigate" && t.target === target.id)
              : undefined);
        }
        if (trig) {
          runTrigger(trig, skill);
          break;
        }
        // Generic attempt: the server rolls (or not), the GM narrates within the license.
        license = LICENSE.free;
        const dc = DIFFICULTY[params.difficulty ?? "normal"] ?? 12;
        let outcome = "automatic";
        if (skill && dc > 0) {
          const r = this.skillCheck(c, skill, dc, dice);
          checks.push(r);
          outcome = r.outcome;
          if (target?.entity && target.kind === "npc") {
            const delta = r.outcome === "success" ? (skill === "intimidation" || skill === "deception" ? 0 : 2) : skill === "intimidation" || skill === "deception" ? -3 : 0;
            if (delta) c.relations[target.entity] = Math.max(-100, Math.min(100, (c.relations[target.entity] ?? 0) + delta));
          }
        } else free = true;
        improvised = {
          intent: params.intent,
          skill: skill ?? null,
          target: target ? { id: target.id, name: target.name } : null,
          outcome,
          note: "この試みは物語の確定事項を変えない。結果は narrative_license の範囲で描写する。",
        };
        if (target?.kind === "npc") npcReaction = this.npcReaction(c, target, turn, this.variantContext(s, st));
        break;
      }
      case "interact": {
        const trig = triggers.find((t) => t.action === "interact" && t.target === params.target_id && t.option === params.option_id);
        if (!trig)
          throw new GameError("INVALID_ACTION", "その行動は今は選べない。", {
            choices: triggers.filter((t) => t.action === "interact").map((t) => ({ target_id: t.target, option_id: t.option })),
          });
        runTrigger(trig);
        break;
      }
      case "use_item": {
        const itemId = params.item_id;
        if (!itemId || !c.items[itemId]) throw new GameError("INVALID_ACTION", "その道具を持っていない。");
        const item = this.items.get(itemId);
        const trig =
          triggers.find((t) => t.action === "use_item" && t.item === itemId && t.target !== undefined && t.target === params.target_id) ??
          triggers.find((t) => t.action === "use_item" && t.item === itemId && !t.target);
        if (trig) runTrigger(trig);
        else if (item?.kind === "consumable" && item.heal) {
          const before = c.hp;
          c.hp = Math.min(c.max_hp, c.hp + dice.roll(item.heal));
          removeItem(c, itemId, 1);
          if (c.condition !== "down" && c.hp > 0) c.condition = c.hp < c.max_hp ? "wounded" : "ok";
          out.texts.push(`${item.name}を使い、HPが${c.hp - before}回復した。`);
        } else if (LIGHT_ITEMS.has(itemId)) {
          if (!st.flags.includes("light")) st.flags.push("light");
          out.texts.push(`${item?.name}に火を灯した。辺りが照らされる。`);
        } else throw new GameError("INVALID_ACTION", "今それを使っても何も起きない。", { hint: "対象を指定するか、別の行動を試す。" });
        break;
      }
      case "cast": {
        const sp = this.spells.get(params.spell_id ?? "");
        if (!sp || !c.spells.includes(sp.id)) throw new GameError("INVALID_ACTION", "その呪文は使えない。", { known: c.spells });
        if (c.mp < sp.mpCost) throw new GameError("INVALID_ACTION", "MPが足りない。");
        c.mp -= sp.mpCost;
        if (sp.kind === "attack") {
          if (!st.combat.active) throw new GameError("INVALID_ACTION", "攻撃呪文は戦闘中のみ使える。");
          const enemyId = this.pickEnemy(st, params.target_id);
          combatLog.push(this.playerAttack(c, s, st, enemyId, dice, out, { ability: sp.ability, damage: sp.dice ?? "1d6", label: sp.name, bonus: 0 }));
        } else if (sp.kind === "heal") {
          const before = c.hp;
          c.hp = Math.min(c.max_hp, c.hp + dice.roll(sp.dice ?? "1d4") + Math.max(0, c.abilities[sp.ability]));
          if (c.hp > 0 && c.condition !== "down") c.condition = c.hp < c.max_hp ? "wounded" : "ok";
          out.texts.push(`${sp.name}を唱え、HPが${c.hp - before}回復した。`);
        } else {
          if (sp.id === "light" && !st.flags.includes("light")) st.flags.push("light");
          out.texts.push(`${sp.name}を唱えた。柔らかな光が辺りを照らす。`);
        }
        break;
      }
      case "attack": {
        const enemyId = this.pickEnemy(st, params.target_id);
        const weapon = this.items.get(c.equipped.weapon);
        combatLog.push(
          this.playerAttack(c, s, st, enemyId, dice, out, {
            ability: weapon?.attackAbility ?? "str",
            damage: weapon?.damage ?? "1d4",
            label: weapon?.name ?? "素手",
            bonus: proficiency(c),
          }),
        );
        break;
      }
      case "defend":
        combat.defending = true;
        out.texts.push("身構えて守りを固めた。");
        break;
      case "flee": {
        const r = this.skillCheck(c, "acrobatics", 12, dice);
        checks.push(r);
        if (r.outcome === "success") {
          st.combat = { active: false, enemies: {} };
          out.combatEnded = true;
          const exit = availableExits(s, st, hostR).find((x) => x.open);
          if (exit) applyEffects(s, st, host, [{ op: "move_to", node: exit.to }], out);
          out.texts.push(`戦闘から逃げ出した${exit ? `（${exit.label}）` : ""}。`);
        } else out.texts.push("逃げ道を塞がれた！");
        break;
      }
      case "inquire": {
        // phase 5, 5-4: the player wants to know something the world has not defined.
        // Recorded for the daily cycle; never answered during play (spec §8.2).
        const subject = String(params.subject ?? params.intent ?? "").trim().slice(0, 80);
        if (!subject) throw new GameError("INVALID_INPUT", "subject に調べたい対象を書いてください（例: 北の山脈の向こう）。");
        const kind = (INQUIRY_KINDS as readonly string[]).includes(params.kind ?? "") ? params.kind! : "other";
        const today = this.today();
        const n =
          one<{ n: number }>(
            this.sql,
            "SELECT COUNT(*) AS n FROM feature_requests WHERE account_id = ? AND world_day = ? AND structured_intent LIKE '{\"kind\":\"inquiry\"%'",
            ep.account_id,
            today,
          )?.n ?? 0;
        let recorded = false;
        if (n < INQUIRIES_PER_DAY) {
          this.sql.run(
            "INSERT INTO feature_requests (id, account_id, episode_id, world_day, structured_intent, status, created_at) VALUES (?, ?, ?, ?, ?, 'queued', ?)",
            randomId("frq"),
            ep.account_id,
            ep.episode_id,
            today,
            JSON.stringify({ kind: "inquiry", topic: kind, subject, region: s.region, scenario: s.id, node: st.node }),
            this.iso(),
          );
          recorded = true;
        }
        license = LICENSE.unknown;
        free = true;
        improvised = {
          inquiry: { subject, kind, recorded },
          note: recorded
            ? "まだ誰も知らない。調べたいという声として記録された。答えは、運営が採用した設定や今後の冒険で明らかになるかもしれない。"
            : "まだ誰も知らない（今日の記録は上限に達している）。",
        };
        break;
      }
      case "propose": {
        // phase 6, 6-1: a wish for a lasting mechanic the game does not have (spec §10.3).
        // Recorded for the operators in the player's own words; nothing is granted in play.
        const wish = String(params.wish ?? params.intent ?? "").trim().slice(0, 200);
        if (!wish) throw new GameError("INVALID_INPUT", "wish にプレイヤーの望みを本人の言葉で書いてください（例: 森のスライムを飼いならして連れて歩きたい）。");
        const kind = (PROPOSAL_KINDS as readonly string[]).includes(params.kind ?? "") ? params.kind! : "other";
        const today = this.today();
        const n = one<{ n: number }>(this.sql, `SELECT COUNT(*) AS n FROM feature_requests WHERE account_id = ? AND world_day = ? AND ${FEATURE_REQUEST_SQL}`, ep.account_id, today)?.n ?? 0;
        let id: string | null = null;
        if (n < 1) {
          id = randomId("frq");
          this.sql.run(
            "INSERT INTO feature_requests (id, account_id, episode_id, world_day, structured_intent, status, created_at) VALUES (?, ?, ?, ?, ?, 'submitted', ?)",
            id,
            ep.account_id,
            ep.episode_id,
            today,
            JSON.stringify({ kind: "feature", topic: kind, wish, region: s.region, scenario: s.id, node: st.node }),
            this.iso(),
          );
        }
        license = LICENSE.research;
        free = true;
        improvised = {
          proposal: { wish, kind, recorded: id !== null, ...(id ? { id } : {}) },
          note: id
            ? "機能の提案として運営に記録された。採用されるとは限らず、採用されても実装には時間がかかる。いまは使えない。"
            : "機能の提案は1日1件まで（今日の分は記録済み）。いまは使えない。",
        };
        break;
      }
      case "withdraw": {
        const res = s.resolutions.find((r) => r.outcome === "withdrawn");
        if (!res) throw new Error("scenario without withdraw resolution");
        return this.finishAct({ ep, s, st, c, dice, turn, actionId, params, out, check: checks, combatLog, resolution: res, reason: "withdrawn" });
      }
    }

    if (free) st.freeActions = (st.freeActions ?? 0) + 1;

    // Enemies act after the player's action while combat continues.
    if (st.combat.active) {
      for (const [enemyId] of Object.entries(st.combat.enemies)) {
        if (c.hp <= 0) break;
        combatLog.push(this.enemyAttack(c, s, enemyId, dice, out, !!combat.defending));
      }
    }

    // Character down → fallback.
    if (c.hp <= 0) {
      c.condition = "down";
      const fb = s.fallbackPolicy.find((f) => f.when === "character_down");
      const res = s.resolutions.find((r) => r.id === fb?.resolution);
      if (res) return this.finishAct({ ep, s, st, c, dice, turn, actionId, params, out, check: checks, combatLog, resolution: res, reason: "character_down" });
    }

    let resolution: Resolution | undefined = findResolution(s, st, host);
    let reason = "resolved";
    // Free actions don't consume the story budget, but a hard cap keeps every episode finite.
    if (!resolution && (turn - (st.freeActions ?? 0) >= s.maxTurns || turn >= s.maxTurns * 2)) {
      const fb = s.fallbackPolicy.find((f) => f.when === "turn_limit");
      resolution = s.resolutions.find((r) => r.id === fb?.resolution);
      reason = "turn_limit";
    }
    // phase 5, 5-3: talking with someone at a tavern or inn passes on one rumour (once per character).
    const listener = actionId === "talk" || (actionId === "attempt" && params.target_id) ? targets.find((x) => x.id === params.target_id && x.kind === "npc") : undefined;
    const heard = !resolution && listener ? this.rumorFor(c.character_id, listener.entity) : undefined;
    return this.finishAct({ ep, s, st, c, dice, turn, actionId, params, out, check: checks, combatLog, resolution, reason, resumed, license, improvised, npcReaction, heard });
  }

  /** In-character material for free dialogue. Public data only. */
  /** The latest world day whose daily report ran ("" before any): canon of that day or earlier is public news. */
  private reportedDay(): string {
    return one<{ d: string | null }>(this.sql, "SELECT MAX(world_day) AS d FROM daily_runs WHERE job = 'report' AND status = 'completed'")?.d ?? "";
  }

  /**
   * phase 5, 5-3: the rumour an NPC passes on to this character, if the NPC
   * stands in a rumour hub: the newest spreading canon of the hub's region
   * (reported, so the morning after) that the character does not know yet.
   */
  private rumorFor(characterId: string, npcId: string | undefined): { fact: string; text: string } | undefined {
    const npc = npcId ? this.world.npcs.find((n) => n.id === npcId) : undefined;
    const loc = npc ? this.world.locations.find((l) => l.id === npc.location) : undefined;
    if (!loc?.rumorHub) return undefined;
    const ids = this.world.facts.filter((f) => f.spread?.regions.includes(loc.region)).map((f) => f.id);
    if (!ids.length) return undefined;
    const reported = this.reportedDay();
    const rows = this.sql.all<{ id: string; text: string; established_at: string }>(
      `SELECT f.id, f.text, f.established_at FROM facts f WHERE f.status = 'established' AND f.visibility = 'public' AND f.id IN (${ids.map(() => "?").join(", ")})
         AND NOT EXISTS (SELECT 1 FROM knowledge k WHERE k.character_id = ? AND k.fact_id = f.id)
       ORDER BY f.established_at DESC, f.rowid DESC`,
      ...ids,
      characterId,
    );
    const hit = rows.find((r) => worldDay(new Date(r.established_at)) <= reported);
    return hit ? { fact: hit.id, text: hit.text } : undefined;
  }

  private npcReaction(
    c: CharacterSheet,
    target: { id: string; name: string; entity?: string; description: string },
    turn: number,
    active: Set<string>,
  ): Json {
    const npc = this.npcView(target.entity, active);
    const rel = npc ? (c.relations[npc.id] ?? 0) : 0;
    const rumors = npc?.rumors ?? [];
    // what changed in the village comes up every other line
    const fresh = npc?.fresh ?? [];
    const mention = fresh.length && turn % 2 === 0 ? fresh[(turn / 2) % fresh.length] : rumors.length ? rumors[turn % rumors.length] : undefined;
    return {
      name: target.name,
      profile: npc?.publicProfile ?? target.description,
      manner: npc?.manner,
      disposition: rel >= 15 ? "親しい" : rel >= 5 ? "好意的" : rel <= -10 ? "敵対的" : rel < 0 ? "警戒している" : "普通",
      may_mention: mention,
      guidance: "この人物として自由に応答してよい。may_mention は話の流れが合えば触れてよい噂。秘密や新事実は語らせない。",
    };
  }

  private pickEnemy(st: EpisodeState, targetId: string | undefined): string {
    const ids = Object.keys(st.combat.enemies);
    if (!st.combat.active || ids.length === 0) throw new GameError("INVALID_ACTION", "攻撃できる敵がいない。");
    if (targetId === undefined && ids.length === 1) return ids[0] as string;
    if (!targetId || !st.combat.enemies[targetId]) throw new GameError("NEEDS_CLARIFICATION", "どの敵を狙うか指定してください。", { enemies: ids });
    return targetId;
  }

  private skillCheck(c: CharacterSheet, skill: string, difficulty: number, dice: DiceStream) {
    const roll = dice.d20();
    const modifier = skillModifier(c, skill);
    const total = roll + modifier;
    return {
      kind: "skill_check",
      skill,
      skill_name: SKILL_NAMES[skill] ?? skill,
      dice: roll,
      modifier,
      total,
      difficulty,
      difficulty_label: difficultyLabel(difficulty),
      outcome: total >= difficulty ? ("success" as const) : ("failure" as const),
    };
  }

  private playerAttack(
    c: CharacterSheet,
    s: CompiledScenario,
    st: EpisodeState,
    enemyId: string,
    dice: DiceStream,
    out: EffectOutput,
    w: { ability: keyof CharacterSheet["abilities"]; damage: string; label: string; bonus: number },
  ) {
    const enemy = st.combat.enemies[enemyId];
    const def = this.enemyDef(s, enemyId);
    const name = s.enemies.find((e) => e.id === enemyId)?.name ?? enemyId;
    if (!enemy || !def) throw new GameError("INVALID_ACTION", "その敵はいない。");
    const roll = dice.d20();
    const modifier = c.abilities[w.ability] + w.bonus;
    const hit = roll === 20 || (roll !== 1 && roll + modifier >= def.defense);
    let damage = 0;
    if (hit) {
      damage = Math.max(1, dice.roll(w.damage) + Math.max(0, c.abilities[w.ability]));
      enemy.hp = Math.max(0, enemy.hp - damage);
      out.texts.push(`${w.label}で${name}を攻撃し、${damage}のダメージを与えた。`);
      if (enemy.hp <= 0) {
        markDefeated(st, enemyId, out);
        out.texts.push(`${name}を倒した！`);
      }
    } else out.texts.push(`${w.label}での攻撃は${name}にかわされた。`);
    return { kind: "player_attack", target: enemyId, dice: roll, modifier, difficulty: def.defense, outcome: hit ? "hit" : "miss", damage, enemy_hp: enemy.hp };
  }

  private enemyAttack(c: CharacterSheet, s: CompiledScenario, enemyId: string, dice: DiceStream, out: EffectOutput, defending: boolean) {
    const def = this.enemyDef(s, enemyId);
    const name = s.enemies.find((e) => e.id === enemyId)?.name ?? enemyId;
    if (!def) return { kind: "enemy_attack", attacker: enemyId, outcome: "none" };
    const roll = dice.d20();
    const target = defense(c, this.items, defending);
    const hit = roll === 20 || (roll !== 1 && roll + def.attack >= target);
    let damage = 0;
    if (hit) {
      damage = Math.max(1, dice.roll(def.damage));
      c.hp = Math.max(0, c.hp - damage);
      c.condition = c.hp <= 0 ? "down" : "wounded";
      out.texts.push(`${name}の攻撃を受け、${damage}のダメージ（HP ${c.hp}/${c.max_hp}）。`);
    } else out.texts.push(`${name}の攻撃をかわした。`);
    return { kind: "enemy_attack", attacker: enemyId, dice: roll, modifier: def.attack, difficulty: target, outcome: hit ? "hit" : "miss", damage, character_hp: c.hp };
  }

  private enemyDef(s: CompiledScenario, enemyId: string): MonsterDef | undefined {
    const e = s.enemies.find((x) => x.id === enemyId);
    return e ? this.monsters.get(e.monster) : undefined;
  }

  private finishAct(a: {
    ep: EpisodeRow;
    s: CompiledScenario;
    st: EpisodeState;
    c: CharacterSheet;
    dice: DiceStream;
    turn: number;
    actionId: string;
    params: Record<string, string>;
    out: EffectOutput;
    check: Json[];
    combatLog: Json[];
    resolution?: Resolution;
    reason: string;
    resumed?: boolean;
    license?: (typeof LICENSE)[keyof typeof LICENSE];
    improvised?: Json;
    npcReaction?: Json;
    heard?: { fact: string; text: string };
  }): Json {
    const { ep, s, st, c, turn, out } = a;
    const before = this.loadCharacter(c.character_id);
    const prev = parseEpisodeState(ep.state);
    const progressed =
      st.clues.length > prev.clues.length ||
      st.flags.length !== prev.flags.length ||
      st.node !== prev.node ||
      st.defeated.length > prev.defeated.length ||
      st.combat.active !== prev.combat.active;
    if (progressed || st.progressTurn === undefined) st.progressTurn = turn;
    let nudge: Json | undefined;
    if (!a.resolution && !st.combat.active && turn - (st.progressTurn ?? 0) >= STALL_TURNS) {
      const h = this.pickHint(s, st, c, turn);
      if (h) {
        nudge = { text: h.text, how: "選択肢として列挙しない。NPCの仕草、環境の変化、キャラクターのふとした気づきとして描写にさりげなく織り込む。" };
        st.hintsGiven = [...(st.hintsGiven ?? []).filter((x) => x !== h.id), h.id];
        st.progressTurn = turn;
      }
    }
    // knowledge from revealed clues
    const eventId = this.emit({
      type: "episode.action_resolved",
      accountId: ep.account_id,
      characterId: c.character_id,
      episodeId: ep.episode_id,
      visibility: "participants",
      payload: {
        turn,
        action: { id: a.actionId, parameters: a.params },
        checks: a.check,
        combat: a.combatLog,
        dice: a.dice.rolls,
        revealed_clues: out.revealedClues,
        summary: out.texts.join(" ").slice(0, 300),
      },
    });
    const eventIds = [eventId];
    for (const clueId of out.revealedClues) {
      const clue = s.clues.find((x) => x.id === clueId);
      if (clue?.fact) this.learnFact(c.character_id, clue.fact, eventId);
    }
    if (a.heard) this.learnFact(c.character_id, a.heard.fact, eventId);

    let status: "active" | "completed" = "active";
    let conclusion: Json | undefined;
    if (a.resolution) {
      const r = this.conclude(ep, s, c, a.resolution, a.reason, eventId);
      status = "completed";
      conclusion = r.conclusion;
      eventIds.push(...r.eventIds);
    }

    this.saveCharacter(c);
    const phase = phaseFor(turn - (st.freeActions ?? 0), s.targetTurns, status);
    this.sql.run(
      "UPDATE episodes SET status = ?, phase = ?, turn = ?, state = ?, updated_at = ? WHERE episode_id = ?",
      status,
      phase,
      turn,
      JSON.stringify(st),
      this.iso(),
      ep.episode_id,
    );
    const after = c;
    const changes: Json = {};
    if (after.hp !== before.hp) changes.hp = after.hp - before.hp;
    if (after.mp !== before.mp) changes.mp = after.mp - before.mp;
    if (after.gold !== before.gold) changes.gold = after.gold - before.gold;
    if (after.xp !== before.xp) changes.xp = after.xp - before.xp;
    const itemDiff = diffItems(before.items, after.items);
    if (Object.keys(itemDiff).length) changes.items = itemDiff;
    const relDiff = diffItems(before.relations, after.relations);
    if (Object.keys(relDiff).length) changes.relations = relDiff;

    const view = this.sceneView(c, s, st, ep.episode_id, turn, status, ep.rng_seed);
    return {
      status: "resolved",
      episode_id: ep.episode_id,
      turn,
      expected_turn: turn,
      world_revision: this.revision(),
      event_ids: eventIds,
      action: { id: a.actionId, parameters: a.params },
      resumed_from_pause: a.resumed ?? false,
      result: {
        checks: a.check,
        combat: a.combatLog,
      },
      narration: out.texts,
      narrative_license: a.license ?? LICENSE.embellish,
      ...(a.improvised ? { improvised: a.improvised } : {}),
      ...(a.npcReaction ? { npc_reaction: a.npcReaction } : {}),
      ...(a.heard
        ? {
            rumor_heard: {
              text: a.heard.text,
              guidance: "話し相手が世間話として伝えた、この地方で広まっている噂（正史）。この人物の言葉で自然に語らせてよい。キャラクターはこれを知識として覚えた。",
            },
          }
        : {}),
      ...(nudge ? { gm_nudge: nudge } : {}),
      revealed_clues: out.revealedClues.map((id) => ({ id, text: s.clues.find((x) => x.id === id)?.text })),
      changes,
      scene: view.scene,
      combat: view.combat,
      objectives: view.objectives,
      character: view.character,
      available_actions: status === "completed" ? [] : this.actionCatalog(s, st, c, turn).actions.map((x) => x.action_id),
      narration_guidance:
        status === "completed"
          ? "冒険は決着した。epilogue を元に結末を描写し、報酬と世界への影響を伝える。rate_adventure で評価を任意で尋ね、次の冒険は get_adventures で確認できると伝える。"
          : this.guidance(s, st, c, turn),
      progress: view.progress,
      ...(conclusion ? { conclusion } : {}),
    };
  }

  private conclude(ep: EpisodeRow, s: CompiledScenario, c: CharacterSheet, r: Resolution, reason: string, causeEventId: string) {
    const xp = Math.min(r.rewards.xp, s.impactLimits.maxXp);
    const gold = Math.min(r.rewards.gold, s.impactLimits.maxGold);
    const prevLevel = c.level;
    c.xp += xp;
    c.gold += gold;
    for (const it of r.rewards.items) c.items[it] = Math.min(99, (c.items[it] ?? 0) + 1);
    c.level = levelForXp(c.xp);
    if (c.level > prevLevel) {
      c.max_hp += 2 * (c.level - prevLevel);
      c.hp = Math.min(c.max_hp, c.hp + 2 * (c.level - prevLevel));
    }
    if (c.hp <= 0 || c.condition === "down") {
      c.hp = 1;
      c.condition = "wounded";
    }
    // Rest after the adventure restores MP.
    c.mp = c.max_mp;

    const eventIds: string[] = [];
    const worldChanges: string[] = [];
    for (const w of r.worldEffects) {
      if (w.op === "set_fact") {
        const def = this.world.facts.find((f) => f.id === w.fact);
        if (!def) continue;
        const current = one<{ status: string }>(this.sql, "SELECT status FROM facts WHERE id = ?", w.fact)?.status;
        if (current === "established") {
          this.learnFact(c.character_id, w.fact, causeEventId);
          continue;
        }
        const canon = this.groupCanon(def);
        if (canon || current === "superseded") {
          // The world keeps its first answer (or the fact is already history):
          // this ending stays the character's personal history.
          const evId = this.emit({
            type: "character.personal_history",
            accountId: ep.account_id,
            characterId: c.character_id,
            episodeId: ep.episode_id,
            visibility: "participants",
            causedBy: [causeEventId],
            payload: { fact_id: w.fact, canon_fact_id: canon ?? null, summary: def.text },
          });
          this.learnFact(c.character_id, w.fact, evId);
          eventIds.push(evId);
          continue;
        }
        const vis = w.visibility === "private" ? "secret" : "public";
        const evId = this.emit({
          type: "world.fact_established",
          accountId: ep.account_id,
          characterId: c.character_id,
          episodeId: ep.episode_id,
          visibility: vis === "public" ? "public" : "participants",
          causedBy: [causeEventId],
          payload: { fact_id: w.fact, summary: def.text },
        });
        this.sql.run(
          `INSERT INTO facts (id, text, status, visibility, source_event_ids, established_at) VALUES (?, ?, 'established', ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET status = 'established', visibility = excluded.visibility,
             source_event_ids = excluded.source_event_ids, established_at = excluded.established_at, superseded_by = NULL, superseded_at = NULL`,
          w.fact,
          def.text,
          vis,
          JSON.stringify([evId]),
          this.iso(),
        );
        this.learnFact(c.character_id, w.fact, evId);
        eventIds.push(evId);
        worldChanges.push(def.text);
        this.supersedeBy(def, evId, { accountId: ep.account_id, characterId: c.character_id, episodeId: ep.episode_id });
      } else {
        const evId = this.emit({
          type: "world.entity_status_changed",
          accountId: ep.account_id,
          characterId: c.character_id,
          episodeId: ep.episode_id,
          visibility: "public",
          causedBy: [causeEventId],
          payload: { entity_id: w.entity, status: w.status, summary: `${w.entity} の状態が ${w.status} になった。` },
        });
        this.sql.run("UPDATE entities SET status = ?, revision = revision + 1 WHERE id = ?", w.status, w.entity);
        eventIds.push(evId);
      }
    }
    const summary = `${c.name}の冒険「${s.title}」は「${r.title}」で決着した（${outcomeName(r.outcome)}）。${r.epilogue}`;
    const evId = this.emit({
      type: "episode.completed",
      accountId: ep.account_id,
      characterId: c.character_id,
      episodeId: ep.episode_id,
      visibility: "participants",
      causedBy: [causeEventId],
      payload: { outcome: r.outcome, resolution_id: r.id, reason, rewards: { xp, gold, items: r.rewards.items }, summary },
    });
    eventIds.push(evId);
    this.sql.run(
      "UPDATE episodes SET outcome = ?, resolution_id = ?, summary = ?, completed_at = ? WHERE episode_id = ?",
      r.outcome,
      r.id,
      summary,
      this.iso(),
      ep.episode_id,
    );
    return {
      eventIds,
      conclusion: {
        outcome: r.outcome,
        outcome_name: outcomeName(r.outcome),
        title: r.title,
        epilogue: r.epilogue,
        reason,
        rewards: { xp, gold, items: r.rewards.items.map((i) => ({ id: i, name: this.items.get(i)?.name ?? i })) },
        level_up: c.level > prevLevel ? c.level : undefined,
        world_changes: worldChanges,
        summary,
      },
    };
  }

  private insertReplanRequest(accountId: string, ep: EpisodeRow, lost: string[]) {
    this.sql.run(
      "INSERT INTO feature_requests (id, account_id, episode_id, world_day, structured_intent, status, created_at) VALUES (?, ?, ?, ?, ?, 'queued', ?)",
      randomId("frq"),
      accountId,
      ep.episode_id,
      this.today(),
      JSON.stringify({ kind: "replan", scenario: ep.scenario_id, lost_dependencies: lost }),
      this.iso(),
    );
  }

  private learnFact(characterId: string, factId: string, eventId: string) {
    const def = this.world.facts.find((f) => f.id === factId);
    if (!def) return;
    // Secret facts become known to the character without becoming public world facts.
    // A fact of an exclusive group is never made canon by merely learning it.
    if (!one(this.sql, "SELECT 1 FROM facts WHERE id = ?", factId))
      this.sql.run(
        "INSERT INTO facts (id, text, status, visibility, source_event_ids, established_at) VALUES (?, ?, ?, ?, ?, ?)",
        factId,
        def.text,
        def.group ? "personal" : "established",
        def.visibility === "public" ? "public" : "secret",
        JSON.stringify([eventId]),
        this.iso(),
      );
    this.sql.run("INSERT OR IGNORE INTO knowledge (character_id, fact_id, learned_event_id) VALUES (?, ?, ?)", characterId, factId, eventId);
  }

  /** The established fact that already answers this fact's exclusive group, if any. */
  private groupCanon(def: WorldDef["facts"][number]): string | undefined {
    if (!def.group) return undefined;
    return this.world.facts.find((f) => f.group === def.group && f.id !== def.id && this.factEstablished(f.id))?.id;
  }

  private markFact(id: string, status: "superseded" | "personal", by: string) {
    this.sql.run("UPDATE facts SET status = ?, superseded_by = ?, superseded_at = ? WHERE id = ?", status, by, this.iso(), id);
  }

  /** Mark the facts `def` supersedes as history (never deleted). */
  private supersedeBy(def: WorldDef["facts"][number], causeEventId: string | undefined, ctx: { accountId?: string; characterId?: string; episodeId?: string }) {
    for (const id of def.supersedes ?? []) {
      if (!this.factEstablished(id)) continue;
      this.markFact(id, "superseded", def.id);
      const target = this.world.facts.find((f) => f.id === id);
      this.emit({
        type: "world.fact_superseded",
        ...ctx,
        visibility: target?.visibility === "public" ? "public" : "private",
        causedBy: causeEventId ? [causeEventId] : [],
        payload: { fact_id: id, superseded_by: def.id, reason: "supersedes", summary: target?.text ?? id },
      });
    }
  }

  /**
   * Bring stored facts in line with the fact definitions (runs at init,
   * idempotent): in each exclusive group the earliest established fact stays
   * canon and later ones become personal history; facts superseded by an
   * established fact become history. Nothing is deleted.
   */
  private reconcileFacts() {
    const groups = new Map<string, string[]>();
    for (const f of this.world.facts) if (f.group) groups.set(f.group, [...(groups.get(f.group) ?? []), f.id]);
    for (const [group, ids] of groups) {
      const rows = this.sql.all<{ id: string }>(
        `SELECT id FROM facts WHERE status = 'established' AND id IN (${ids.map(() => "?").join(", ")}) ORDER BY established_at, rowid`,
        ...ids,
      );
      const [canon, ...later] = rows;
      for (const r of later) {
        this.markFact(r.id, "personal", canon!.id);
        this.emit({
          type: "world.fact_superseded",
          visibility: "private",
          payload: { fact_id: r.id, superseded_by: canon!.id, reason: "exclusive_group", group },
        });
      }
    }
    for (const f of this.world.facts) if (f.supersedes?.length && this.factEstablished(f.id)) this.supersedeBy(f, undefined, {});
  }

  private pauseAdventure(accountId: string, episodeId: string) {
    const ep = this.loadEpisode(accountId, episodeId);
    if (ep.status !== "active") throw new GameError("INVALID_ACTION", `この冒険は中断できる状態ではありません（${ep.status}）。`);
    this.sql.run("UPDATE episodes SET status = 'paused', updated_at = ? WHERE episode_id = ?", this.iso(), episodeId);
    const ev = this.emit({
      type: "episode.paused",
      accountId,
      characterId: ep.character_id,
      episodeId,
      visibility: "participants",
      payload: { turn: ep.turn, summary: "冒険を中断した。" },
    });
    return {
      status: "paused",
      episode_id: episodeId,
      turn: ep.turn,
      event_ids: [ev],
      next_step: "resume_game で再開できます（冒険権は再消費しません）。",
    };
  }

  /** The character with the account's open adventure, else the one that played last, else the first created. */
  private defaultCharacterId(accountId: string, all: { character_id: string }[]): string | undefined {
    const open = this.accountOpenEpisode(accountId);
    if (open) return open.character_id;
    const last = one<{ character_id: string }>(
      this.sql,
      "SELECT character_id FROM episodes WHERE account_id = ? ORDER BY started_at DESC LIMIT 1",
      accountId,
    );
    return last?.character_id ?? all[0]?.character_id;
  }

  private resumeGame(accountId: string, requestedCharacterId?: string) {
    const all = this.listCharacters(accountId).characters;
    const characterId = requestedCharacterId ?? this.defaultCharacterId(accountId, all);
    if (!characterId) {
      return {
        character: null,
        active_episode: null,
        last_result: null,
        play_budget: this.playBudget(accountId),
        world_intro: this.world.intro,
        gm_guidance: GM_INSTRUCTIONS,
        next_step: "キャラクターを作成するか、まずプレイヤーに確認する。",
      };
    }
    const c = this.ownedCharacter(accountId, characterId);
    const ep = this.openEpisode(characterId);
    const last = one<EpisodeRow>(
      this.sql,
      "SELECT * FROM episodes WHERE character_id = ? AND status = 'completed' ORDER BY completed_at DESC LIMIT 1",
      characterId,
    );
    const completedCount = one<{ n: number }>(this.sql, "SELECT COUNT(*) AS n FROM episodes WHERE character_id = ? AND status = 'completed'", characterId)?.n ?? 0;
    let active: Json | null = null;
    if (ep) {
      const s = this.scenarioFor(ep);
      const st = parseEpisodeState(ep.state);
      const recent = this.sql
        .all<{ payload: string }>(
          "SELECT payload FROM world_events WHERE episode_id = ? AND type = 'episode.action_resolved' ORDER BY seq DESC LIMIT 3",
          ep.episode_id,
        )
        .map((r) => (JSON.parse(r.payload) as Json).summary)
        .reverse();
      active = {
        ...this.sceneView(c, s, st, ep.episode_id, ep.turn, ep.status, ep.rng_seed),
        hook: this.introduction(s, st).hook,
        recap: recent,
        narration_guidance: `${ep.status === "paused" ? "中断していた冒険を再開する。" : ""}これまでのあらすじ（recap）を短く伝え、現在の場面を描写して次の行動を尋ねる。`,
      };
    }
    const others = all.filter((o) => o.character_id !== characterId);
    return {
      character: this.publicSheet(c),
      other_characters: others.length ? others.map((o) => ({ character_id: o.character_id, name: o.name, level: o.level })) : undefined,
      active_episode: active,
      last_result: last ? { episode_id: last.episode_id, outcome: last.outcome, summary: last.summary } : null,
      play_budget: this.playBudget(accountId),
      world_intro: completedCount === 0 ? this.world.intro : undefined,
      world_news: this.worldNews(),
      proposal_news: this.releasedProposalNews(accountId),
      gm_guidance: GM_INSTRUCTIONS,
      next_step: active
        ? "active_episode の場面から再開する。行動の前に get_actions を確認する。"
        : "get_adventures で冒険の候補を確認する。",
    };
  }

  private getHistory(accountId: string, characterId: string, cursor?: number, limit = 20) {
    this.ownedCharacter(accountId, characterId);
    const rows = this.sql.all<{ seq: number; event_id: string; type: string; episode_id: string | null; world_day: string; payload: string; created_at: string }>(
      `SELECT seq, event_id, type, episode_id, world_day, payload, created_at FROM world_events
       WHERE character_id = ? ${cursor ? "AND seq < ?" : ""} ORDER BY seq DESC LIMIT ?`,
      ...(cursor ? [characterId, cursor, limit] : [characterId, limit]),
    );
    const episodes = this.sql.all<{ episode_id: string; scenario_id: string; outcome: string | null; summary: string | null; started_at: string; status: string }>(
      "SELECT episode_id, scenario_id, outcome, summary, started_at, status FROM episodes WHERE character_id = ? ORDER BY started_at DESC LIMIT 20",
      characterId,
    );
    return {
      events: rows.map((r) => ({
        event_id: r.event_id,
        type: r.type,
        episode_id: r.episode_id,
        world_day: r.world_day,
        summary: (JSON.parse(r.payload) as Json).summary,
        created_at: r.created_at,
      })),
      episodes,
      next_cursor: rows.length === limit ? rows[rows.length - 1]?.seq : null,
    };
  }

  private getRules(topic?: string) {
    if (topic) {
      const text = RULE_TOPICS[topic];
      if (!text) throw new GameError("NOT_FOUND", "そのトピックはありません。", { topics: Object.keys(RULE_TOPICS) });
      return { rules_version: RULES_VERSION, topic, text };
    }
    return {
      rules_version: RULES_VERSION,
      topics: RULE_TOPICS,
      races: this.world.races.map((r) => ({ id: r.id, name: r.name, description: r.description, bonus: r.bonus })),
      classes: this.world.classes.map((c) => ({ id: c.id, name: c.name, hp: c.hp, mp: c.mp, trained_skills: c.trainedSkills, spells: c.spells })),
    };
  }

  private rateAdventure(accountId: string, input: Json) {
    const ep = this.loadEpisode(accountId, String(input.episode_id));
    if (ep.status !== "completed") throw new GameError("INVALID_ACTION", "評価は冒険の完了後にできます。");
    this.sql.transaction(() => {
      this.sql.run(
        "INSERT INTO ratings (episode_id, account_id, score, comment, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(episode_id) DO UPDATE SET score = excluded.score, comment = excluded.comment",
        ep.episode_id,
        accountId,
        Number(input.score),
        input.comment ? sanitizeText(String(input.comment), 1000) : null,
        this.iso(),
      );
    });
    return { status: "recorded", episode_id: ep.episode_id, score: input.score };
  }

  // ------------------------------------------------------------ helpers

  private host(c: CharacterSheet, st: EpisodeState, s: CompiledScenario, dice: DiceStream, turn: number): Host {
    return {
      turn: () => turn,
      hasItem: (item) => (c.items[item] ?? 0) > 0,
      gold: () => c.gold,
      knows: (fact) => this.characterKnows(c.character_id, fact),
      relation: (npc) => c.relations[npc] ?? 0,
      spawnEnemy: (enemyId) => {
        const m = this.enemyDef(s, enemyId);
        const hp = m?.hp ?? 5;
        return { hp, maxHp: hp };
      },
      applyCharacterEffect: (e) => {
        switch (e.op) {
          case "damage": {
            const d = dice.roll(e.amount);
            c.hp = Math.max(0, c.hp - d);
            c.condition = c.hp <= 0 ? "down" : "wounded";
            return `${d}のダメージを受けた（HP ${c.hp}/${c.max_hp}）。`;
          }
          case "heal": {
            const before = c.hp;
            c.hp = Math.min(c.max_hp, c.hp + dice.roll(e.amount));
            return `HPが${c.hp - before}回復した。`;
          }
          case "give_item":
            c.items[e.item] = Math.min(99, (c.items[e.item] ?? 0) + e.qty);
            return `${this.items.get(e.item)?.name ?? e.item}を手に入れた。`;
          case "take_item":
            removeItem(c, e.item, e.qty);
            return undefined;
          case "gold": {
            const before = c.gold;
            c.gold = Math.max(0, c.gold + e.amount);
            return c.gold > before ? `${c.gold - before}ゴールドを得た。` : `${before - c.gold}ゴールドを失った。`;
          }
          case "relation": {
            c.relations[e.npc] = Math.max(-100, Math.min(100, (c.relations[e.npc] ?? 0) + e.delta));
            return undefined;
          }
        }
      },
    };
  }

  private readHost(c: CharacterSheet, turn: number): CondHost {
    return {
      turn: () => turn,
      hasItem: (item: string) => (c.items[item] ?? 0) > 0,
      gold: () => c.gold,
      knows: (fact: string) => this.characterKnows(c.character_id, fact),
      relation: (npc: string) => c.relations[npc] ?? 0,
    };
  }

  /**
   * Facts a scenario can itself settle (and every fact in their exclusive
   * groups). While playing it, variants keyed to them are not applied, so the
   * scenario's own question stays open even after someone else settled it.
   */
  private openQuestions(s: CompiledScenario): Set<string> {
    const key = `${s.id}@${s.version}`;
    const hit = this.openQuestionCache.get(key);
    if (hit) return hit;
    const set = new Set<string>();
    const groups = new Set<string>();
    for (const r of s.resolutions)
      for (const w of r.worldEffects)
        if (w.op === "set_fact") {
          set.add(w.fact);
          const g = this.world.facts.find((f) => f.id === w.fact)?.group;
          if (g) groups.add(g);
        }
    for (const f of this.world.facts) if (f.group && groups.has(f.group)) set.add(f.id);
    this.openQuestionCache.set(key, set);
    return set;
  }

  /** Variant facts that apply in this episode: canon at its start and not the scenario's own question. */
  private variantContext(s: CompiledScenario, st: EpisodeState): Set<string> {
    const open = this.openQuestions(s);
    return new Set((st.worldFacts ?? []).filter((f) => !open.has(f)));
  }

  /** How the place has changed (public variants), as background for the GM; omitted when unchanged. */
  private locationChanges(locationId: string, s: CompiledScenario, st: EpisodeState): { location_changes?: string[] } {
    const loc = this.world.locations.find((l) => l.id === locationId);
    if (!loc?.variants?.length) return {};
    const active = this.variantContext(s, st);
    const changes = loc.variants.filter((x) => active.has(x.when)).map((x) => x.description);
    return changes.length ? { location_changes: changes } : {};
  }

  /** Public view of an NPC with the variants that apply. */
  private npcView(npcId: string | undefined, active: Set<string>) {
    const npc = npcId ? this.world.npcs.find((n) => n.id === npcId) : undefined;
    if (!npc) return undefined;
    let publicProfile = npc.publicProfile;
    let manner = npc.manner;
    const fresh: string[] = [];
    for (const v of npc.variants ?? [])
      if (active.has(v.when)) {
        if (v.publicProfile) publicProfile = v.publicProfile;
        if (v.manner) manner = v.manner;
        fresh.push(...(v.rumors ?? []));
      }
    return { id: npc.id, publicProfile, manner, rumors: [...fresh, ...(npc.rumors ?? [])], fresh };
  }

  /**
   * Recent changes to the world: public canon established by play (not the
   * initial setting), newest first, with what each one replaced.
   */
  private worldNews(limit = 5): string[] {
    const rows = this.sql.all<{ id: string; text: string }>(
      "SELECT id, text FROM facts WHERE visibility = 'public' AND status = 'established' ORDER BY established_at DESC, rowid DESC LIMIT ?",
      limit + this.initialFacts.size,
    );
    return rows
      .filter((r) => !this.initialFacts.has(r.id))
      .slice(0, limit)
      .map((r) => {
        const replaced = this.sql.all<{ text: string }>(
          "SELECT text FROM facts WHERE superseded_by = ? AND status = 'superseded' AND visibility = 'public' ORDER BY rowid",
          r.id,
        );
        return replaced.length ? `${r.text}（以前は「${replaced.map((x) => x.text).join("」「")}」）` : r.text;
      });
  }

  private characterKnows(characterId: string, factId: string): boolean {
    return !!one(this.sql, "SELECT 1 AS x FROM knowledge WHERE character_id = ? AND fact_id = ?", characterId, factId);
  }

  /** The subset of ids that are current canon (status established). */
  private establishedAmong(ids: string[]): string[] {
    const rows = this.sql.all<{ id: string }>(
      `SELECT id FROM facts WHERE status = 'established' AND id IN (${ids.map(() => "?").join(",")}) ORDER BY id`,
      ...ids,
    );
    return rows.map((r) => r.id);
  }

  private emit(e: {
    type: string;
    accountId?: string;
    characterId?: string;
    episodeId?: string;
    visibility: "public" | "participants" | "private";
    payload: Json;
    causedBy?: string[];
  }): string {
    const eventId = randomId("evt");
    this.sql.run(
      `INSERT INTO world_events (event_id, type, account_id, character_id, episode_id, world_day, payload, caused_by, visibility, rule_version, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      eventId,
      e.type,
      e.accountId ?? null,
      e.characterId ?? null,
      e.episodeId ?? null,
      this.today(),
      JSON.stringify(e.payload),
      JSON.stringify(e.causedBy ?? []),
      e.visibility,
      RULES_VERSION,
      this.iso(),
    );
    if (e.visibility === "public")
      this.sql.run("INSERT INTO outbox (event_id, destination, status) VALUES (?, 'chronicle', 'pending')", eventId);
    return eventId;
  }

  private audit(actor: string, action: string, target: string | null, reason: string | null, details?: Json) {
    this.sql.run(
      "INSERT INTO audit_log (id, actor, action, target, reason, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      randomId("aud"),
      actor,
      action,
      target,
      reason,
      details ? JSON.stringify(details) : null,
      this.iso(),
    );
  }

  private revision(): number {
    return one<{ seq: number }>(this.sql, "SELECT MAX(seq) AS seq FROM world_events")?.seq ?? 0;
  }

  private today(): string {
    return worldDay(this.now());
  }

  private iso(): string {
    return this.now().toISOString();
  }
}

interface ActInput {
  episode_id: string;
  action_id: string;
  parameters?: Record<string, string>;
  expected_turn: number;
  request_id: string;
}

function phaseFor(turn: number, target: number, status: string): string {
  if (status === "completed") return "epilogue";
  if (turn < 2) return "intro";
  if (turn < target * 0.5) return "exploration";
  if (turn < target * 0.8) return "turning_point";
  return "climax";
}

function outcomeName(o: string): string {
  return { success: "成功", partial: "部分的な決着", failure: "失敗", withdrawn: "撤退" }[o] ?? o;
}

function raceName(world: WorldDef, race: string): string {
  return world.races.find((r) => r.id === race)?.name ?? race;
}

function removeItem(c: CharacterSheet, item: string, qty: number) {
  const have = c.items[item] ?? 0;
  if (have <= qty) delete c.items[item];
  else c.items[item] = have - qty;
}

function diffItems(a: Record<string, number>, b: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const d = (b[k] ?? 0) - (a[k] ?? 0);
    if (d !== 0) out[k] = d;
  }
  return out;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: strip control characters from user text
const CONTROL = /[\u0000-\u001f\u007f​-‏‪-‮]/g;

function sanitizeName(s: string, max: number): string {
  const v = s.replace(CONTROL, "").trim().slice(0, max);
  if (!v) throw new GameError("INVALID_INPUT", "名前が空です。");
  return v;
}

function sanitizeText(s: string, max: number): string {
  return s.replace(CONTROL, " ").trim().slice(0, max);
}

export { evalCond };
