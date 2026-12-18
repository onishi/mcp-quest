import { type CompiledScenario, type CompileIssue, type WorldCatalog, compileScenario } from "@mcp-quest/scenario-dsl";
import type { WorldDef } from "@mcp-quest/world";

export function catalogOf(world: WorldDef): WorldCatalog {
  return {
    items: new Set(world.items.map((i) => i.id)),
    monsters: new Set(world.monsters.map((m) => m.id)),
    entities: new Set([...world.locations.map((l) => l.id), ...world.npcs.map((n) => n.id)]),
    facts: new Set(world.facts.map((f) => f.id)),
    secretFacts: new Set(world.facts.filter((f) => f.visibility === "secret").map((f) => f.id)),
    factGroups: new Map(world.facts.filter((f) => f.group).map((f) => [f.id, f.group!])),
  };
}

/** World-level fact checks: supersedes must reference other known facts, and never a fact of the same group. */
export function factDefinitionErrors(world: WorldDef): string[] {
  const byId = new Map(world.facts.map((f) => [f.id, f]));
  const errors: string[] = [];
  if (byId.size !== world.facts.length) errors.push("duplicate fact id");
  for (const f of world.facts)
    for (const s of f.supersedes ?? []) {
      const t = byId.get(s);
      if (!t) errors.push(`${f.id}: supersedes unknown fact ${s}`);
      else if (s === f.id) errors.push(`${f.id}: supersedes itself`);
      else if (f.group && t.group === f.group) errors.push(`${f.id}: supersedes ${s} of the same group (the group already excludes it)`);
    }
  // Variants are public text: keying one to a secret fact would leak that the secret is true.
  const variants = [
    ...world.npcs.flatMap((n) => (n.variants ?? []).map((v) => ({ owner: n.id, when: v.when }))),
    ...world.locations.flatMap((l) => (l.variants ?? []).map((v) => ({ owner: l.id, when: v.when }))),
  ];
  for (const v of variants) {
    const f = byId.get(v.when);
    if (!f) errors.push(`${v.owner}: variant for unknown fact ${v.when}`);
    else if (f.visibility !== "public") errors.push(`${v.owner}: variant for secret fact ${v.when}`);
  }
  const regions = new Set(world.locations.map((l) => l.region));
  for (const f of world.facts)
    if (f.spread) {
      if (f.visibility !== "public") errors.push(`${f.id}: a secret fact cannot spread`);
      if (f.initial) errors.push(`${f.id}: an initial fact is common knowledge, it does not spread`);
      if (!f.spread.regions.length) errors.push(`${f.id}: spread needs regions`);
      for (const r of f.spread.regions)
        if (!regions.has(r)) errors.push(`${f.id}: spread to unknown region ${r}`);
        else if (!world.locations.some((l) => l.region === r && l.rumorHub && world.npcs.some((n) => n.location === l.id)))
          errors.push(`${f.id}: region ${r} has no rumour hub with people`);
    }
  errors.push(...loreDefinitionErrors(world));
  return errors;
}

/**
 * Encyclopedia entries (phase 5, 5-1) are public text: answers must be known
 * public facts, and all answers of one entry must share one exclusive group so
 * that at most one of them can ever be canon (同時発見の矛盾なし).
 */
export function loreDefinitionErrors(world: WorldDef): string[] {
  const byId = new Map(world.facts.map((f) => [f.id, f]));
  const regions = new Set(world.locations.map((l) => l.region));
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const e of world.lore ?? []) {
    if (seen.has(e.id)) errors.push(`${e.id}: duplicate lore id`);
    seen.add(e.id);
    if (!regions.has(e.region)) errors.push(`${e.id}: unknown region ${e.region}`);
    if (!e.title.trim() || !e.summary.trim()) errors.push(`${e.id}: title and summary are required`);
    if (!e.answers) continue;
    if (e.answers.length === 0) errors.push(`${e.id}: answers must not be empty (omit it for known lore)`);
    const groups = new Set<string | undefined>();
    for (const a of e.answers) {
      const f = byId.get(a);
      if (!f) errors.push(`${e.id}: answer ${a} is not a known fact`);
      else if (f.visibility !== "public") errors.push(`${e.id}: answer ${a} is a secret fact`);
      else groups.add(f.group);
    }
    if (groups.has(undefined) && e.answers.length > 1) errors.push(`${e.id}: answers need an exclusive group`);
    else if (groups.size > 1) errors.push(`${e.id}: answers span several groups`);
  }
  return errors;
}

export interface CompiledWorld {
  world: WorldDef;
  scenarios: CompiledScenario[];
  warnings: Array<{ scenario: string; issues: CompileIssue[] }>;
}

/** Compile all scenarios of a world. Fails closed: any invalid scenario aborts. */
export async function compileWorld(world: WorldDef): Promise<CompiledWorld> {
  const factErrors = factDefinitionErrors(world);
  if (factErrors.length) throw new Error(`world fact definitions are invalid:\n${factErrors.join("\n")}`);
  const catalog = catalogOf(world);
  const scenarios: CompiledScenario[] = [];
  const warnings: CompiledWorld["warnings"] = [];
  const failures: string[] = [];
  for (const src of world.scenarios) {
    const id = (src as { id?: string }).id ?? "?";
    const r = await compileScenario(src, catalog);
    if (!r.ok) failures.push(`${id}: ${r.errors.map((e) => `${e.path}: ${e.message}`).join("; ")}`);
    else scenarios.push(r.scenario);
    if (r.warnings.length) warnings.push({ scenario: id, issues: r.warnings });
  }
  if (failures.length) throw new Error(`scenario compilation failed:\n${failures.join("\n")}`);
  return { world, scenarios, warnings };
}
