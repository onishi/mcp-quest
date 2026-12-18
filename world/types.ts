export type Ability = "str" | "dex" | "int" | "wil" | "cha" | "per";
export type Race = "human" | "elf" | "dwarf";
export type ClassId = "warrior" | "mage" | "thief" | "cleric";

export interface LocationDef {
  id: string;
  name: string;
  description: string;
  region: string;
  /** what has changed about the place once a public fact is canon (all that apply are shown) */
  variants?: LocationVariant[];
  /** phase 5, 5-3: people here pass on the region's rumours (tavern, inn) */
  rumorHub?: boolean;
}

/** Public text that applies while `when` (a public fact) is world canon. */
export interface LocationVariant {
  when: string;
  /** one sentence describing the change, e.g. "The bell rings morning and evening." */
  description: string;
}

export interface NpcVariant {
  when: string;
  publicProfile?: string;
  manner?: string;
  /** shared before the base rumours */
  rumors?: string[];
}

export interface NpcDef {
  id: string;
  name: string;
  role: string;
  location: string;
  publicProfile: string;
  /** public: how this NPC talks, for in-character free dialogue */
  manner?: string;
  /** public small talk / rumours the NPC may share in free dialogue (never secrets) */
  rumors?: string[];
  /** server-only; never returned to players */
  goals: string[];
  fears: string[];
  secrets: string[];
  /** public changes once a public fact is canon (later entries win) */
  variants?: NpcVariant[];
}

export interface ItemDef {
  id: string;
  name: string;
  kind: "weapon" | "armor" | "consumable" | "tool" | "treasure" | "quest";
  description: string;
  value: number;
  /** weapon damage dice, e.g. 1d8 */
  damage?: string;
  /** ability used for weapon attacks */
  attackAbility?: Ability;
  armor?: number;
  /** consumable effect */
  heal?: string;
}

export interface MonsterDef {
  id: string;
  name: string;
  hp: number;
  defense: number;
  attack: number;
  damage: string;
  description: string;
}

export interface SpellDef {
  id: string;
  name: string;
  classes: ClassId[];
  mpCost: number;
  kind: "attack" | "heal" | "utility";
  dice?: string;
  ability: Ability;
  description: string;
}

export interface FactDef {
  id: string;
  text: string;
  /** public: anyone may learn; secret: only via in-game discovery */
  visibility: "public" | "secret";
  /** initially true in the world */
  initial?: boolean;
  /**
   * Exclusive group: facts that answer the same question (e.g. what became of
   * the goblins). Only the first one established becomes world canon; a later
   * ending in the same group stays the character's personal history.
   */
  group?: string;
  /** Facts that stop being current when this one is established (kept as history, status superseded). */
  supersedes?: string[];
  /**
   * phase 5, 5-3: public canon that spreads as rumour. From the morning after
   * it is established (once the daily report ran), the rumour hubs of these
   * regions (tavern, inn) tell it, and a character who talks with them learns
   * it (`knows`). Regions beyond the fact's own are the marked cross-region case.
   */
  spread?: { regions: string[] };
}

export interface ClassDef {
  id: ClassId;
  name: string;
  abilities: Record<Ability, number>;
  hp: number;
  mp: number;
  trainedSkills: string[];
  startingItems: string[];
  equipped: { weapon: string; armor?: string };
  spells: string[];
}

export interface RaceDef {
  id: Race;
  name: string;
  bonus: Partial<Record<Ability, number>>;
  description: string;
}

/**
 * A function the community needs (phase 4, 4-2; spec §7.1 "人物と役割を分離する").
 * The role is vacant when none of its holders is alive. Public data: the
 * daily consequence job reports vacancies to operators, and later stages open
 * successor adventures from them.
 */
export interface RoleDef {
  id: string;
  name: string;
  region: string;
  /** NPC ids who fill the role */
  holders: string[];
  /** what the vacancy means for the place (public) */
  need: string;
  /** NPC ids who could take over (hints for successor adventures) */
  successors?: string[];
  /** public facts that also leave the role vacant while the holders live (e.g. the holder quit) */
  vacatedBy?: string[];
  /**
   * phase 4, 4-3: the public fact the daily consequence job establishes the
   * morning after the role becomes vacant; successor adventures require it
   */
  vacancyFact?: string;
  /** public facts that mean someone took the role over (the role is no longer vacant) */
  fillFacts?: string[];
}

/**
 * An encyclopedia entry (phase 5, 5-1; spec §8 Lore). Public text only.
 * Without `answers` the entry is known lore. With `answers` it is an open
 * question ("未解明") until one of those public facts becomes world canon; the
 * answers must share one exclusive group, so only one of them can ever be
 * canon (a later ending stays personal history).
 */
export interface LoreDef {
  id: string;
  title: string;
  region: string;
  /** public: what everyone already knows (shown even while the question is open) */
  summary: string;
  /** public fact ids of one exclusive group; the canon one is the settled answer */
  answers?: string[];
}

export interface WorldDef {
  id: string;
  name: string;
  intro: string;
  startLocation: string;
  locations: LocationDef[];
  npcs: NpcDef[];
  items: ItemDef[];
  monsters: MonsterDef[];
  spells: SpellDef[];
  facts: FactDef[];
  roles: RoleDef[];
  /** encyclopedia entries (phase 5, 5-1) */
  lore?: LoreDef[];
  classes: ClassDef[];
  races: RaceDef[];
  scenarios: unknown[];
}
