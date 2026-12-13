/**
 * Sequel reachability (design §4 C2): which world facts can ever become canon,
 * and which scenarios can ever be started.
 *
 * A fact can become canon if it is initial, or a `set_fact` world effect of a
 * resolution of a startable scenario. A scenario is startable once all of its
 * `requiresFacts` and at least one of its `requiresAnyFacts` can become canon.
 * Computed as a fixpoint, so a sequel of a dead sequel is dead too.
 *
 * Phase 4, 4-3: a role's `vacancyFact` (established by the daily consequence
 * job) can become canon once the role can become vacant: a startable scenario
 * sets a holder's status to something other than alive, or one of the role's
 * `vacatedBy` facts can become canon.
 *
 * Deliberately optimistic: `forbidsFacts`, exclusive groups, supersedes and
 * level requirements are ignored. It finds content that can never open, not
 * content that might not open in one particular world.
 */
import type { CompiledScenario } from "@mcp-quest/scenario-dsl";
import type { WorldDef } from "@mcp-quest/world";

export interface FactReachability {
  /** facts that can become canon in some world */
  reachableFacts: Set<string>;
  /** scenario ids that can never be started (error) */
  deadScenarios: string[];
  /** scenario conditions `{worldFact}` on facts that can never be canon (warning: the branch is never taken) */
  deadWorldFactConditions: Array<{ scenario: string; fact: string }>;
  /** NPC/location variants keyed to facts that can never be canon (warning: the text never shows) */
  deadVariants: Array<{ owner: string; fact: string }>;
}

function worldFactRefs(value: unknown, out: Set<string>): Set<string> {
  if (Array.isArray(value)) for (const v of value) worldFactRefs(v, out);
  else if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) {
      if (k === "worldFact" && typeof v === "string") out.add(v);
      else worldFactRefs(v, out);
    }
  return out;
}

export function factReachability(world: WorldDef, scenarios: CompiledScenario[]): FactReachability {
  const reachable = new Set(world.facts.filter((f) => f.initial).map((f) => f.id));
  const startable = new Set<string>();
  const canStart = (s: CompiledScenario) =>
    s.eligibility.requiresFacts.every((f) => reachable.has(f)) &&
    (!s.eligibility.requiresAnyFacts?.length || s.eligibility.requiresAnyFacts.some((f) => reachable.has(f)));
  const lostEntities = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const r of world.roles ?? []) {
      if (!r.vacancyFact || reachable.has(r.vacancyFact)) continue;
      if (r.holders.some((h) => lostEntities.has(h)) || (r.vacatedBy ?? []).some((f) => reachable.has(f))) {
        reachable.add(r.vacancyFact);
        changed = true;
      }
    }
    for (const s of scenarios) {
      if (startable.has(s.id) || !canStart(s)) continue;
      startable.add(s.id);
      changed = true;
      for (const r of s.resolutions)
        for (const w of r.worldEffects) {
          if (w.op === "set_fact") reachable.add(w.fact);
          else if (w.op === "set_entity_status" && w.status !== "alive") lostEntities.add(w.entity);
        }
    }
  }
  const deadScenarios = [...new Set(scenarios.map((s) => s.id))].filter((id) => !startable.has(id));
  const deadWorldFactConditions = scenarios.flatMap((s) =>
    [...worldFactRefs(s.nodes, worldFactRefs(s.triggers, worldFactRefs(s.resolutions, new Set())))]
      .filter((f) => !reachable.has(f))
      .map((fact) => ({ scenario: s.id, fact })),
  );
  const deadVariants = [
    ...world.npcs.flatMap((n) => (n.variants ?? []).map((v) => ({ owner: n.id, fact: v.when }))),
    ...world.locations.flatMap((l) => (l.variants ?? []).map((v) => ({ owner: l.id, fact: v.when }))),
  ].filter((v) => !reachable.has(v.fact));
  return { reachableFacts: reachable, deadScenarios, deadWorldFactConditions, deadVariants };
}
