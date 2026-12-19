/**
 * One random-policy run of a scenario (spec §5.3/§17), shared by the simulation
 * test and the report. Throws on any broken invariant.
 */
import { GameError, hash53 } from "@mcp-quest/kernel";
import { worldFactRefs } from "@mcp-quest/scenario-dsl";
import { compiled, makeKernel, newCharacter, newPlayer, rid } from "../helpers/world.js";

export const CLASSES = ["warrior", "mage", "thief", "cleric"];

/** Endings the compiler adds to every scenario, as opposed to the authored ones. */
export const FALLBACK_RESOLUTIONS = new Set(["r_withdraw", "r_timeout", "r_down", "r_dep_lost"]);

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

function pick<T = any>(arr: T[], r: number): T {
  return arr[Math.floor(r * arr.length) % arr.length] as T;
}

export function play(seed: number, scenarioId: string, cls: string) {
  let n = 0;
  const rnd = () => (hash53(`${seed}:${n++}`) % 10000) / 10000;
  const { kernel } = makeKernel({ seed: () => `sim-${seed}` });
  // Sequels need their prerequisite facts; every other run also sets the world
  // facts the scenario branches on, so both sides of each branch are explored.
  const s = compiled.scenarios.find((x) => x.id === scenarioId)!;
  const anyOf = s.eligibility.requiresAnyFacts ?? [];
  const oneOf = anyOf.length ? [anyOf[seed % anyOf.length]!] : [];
  const facts = [...s.eligibility.requiresFacts, ...oneOf, ...(seed % 2 ? worldFactRefs(s) : [])];
  for (const f of new Set(facts))
    kernel.sql.run(
      "INSERT OR REPLACE INTO facts (id, text, status, visibility, established_at) VALUES (?, 'sim', 'established', 'public', '2026-01-01T00:00:00Z')",
      f,
    );
  const acc = newPlayer(kernel);
  const chr = newCharacter(kernel, acc, cls);
  const start = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: scenarioId, request_id: rid() }) as any;
  const ep = start.episode_id as string;
  let turn = 0;
  let last: any = start;
  const outcomes = new Set<string>();
  for (let step = 0; step < 200; step++) {
    const { actions, affordances } = kernel.call(acc, "get_actions", { episode_id: ep }) as any;
    // Avoid withdrawing most of the time so we explore the scenario.
    // inquire and propose only record a question or a wish (5-4, 6-1); they never move the story, so the random player skips them.
    const candidates: any[] = actions.filter((a: any) => a.action_id !== "inquire" && a.action_id !== "propose" && (a.action_id !== "withdraw" || rnd() < 0.02) && (a.action_id !== "interact" || affordances.some((x: any) => x.via === "interact")));
    const a = pick<any>(candidates, rnd());
    const params: Record<string, string> = {};
    const p: any = a.parameters;
    if (a.action_id === "attempt") {
      const aff = affordances.filter((x: any) => x.via === "attempt");
      if (aff.length && rnd() < 0.6) {
        const x = pick<any>(aff, rnd());
        params.target_id = x.target_id;
        params.skill = rnd() < 0.7 ? pick<string>(x.skills, rnd()) : pick<any>(p.skill, rnd()).id;
      } else {
        if (p.target_id.length && rnd() < 0.8) params.target_id = pick<any>(p.target_id, rnd()).id;
        if (rnd() < 0.8) params.skill = pick<any>(p.skill, rnd()).id;
      }
      params.intent = "シミュレーション";
    }
    if (a.action_id === "move") params.to = pick<any>(p.to, rnd()).id;
    if (a.action_id === "investigate") params.target_id = pick<any>(p.target_id, rnd()).id;
    if (a.action_id === "talk") {
      params.target_id = pick<any>(p.target_id, rnd()).id;
      params.approach = pick<any>(p.approach, rnd());
    }
    if (a.action_id === "interact") {
      const c = pick<any>(affordances.filter((x: any) => x.via === "interact"), rnd());
      params.target_id = c.target_id;
      params.option_id = c.option_id;
    }
    if (a.action_id === "use_item") params.item_id = pick<any>(p.item_id, rnd()).id;
    if (a.action_id === "attack") check(p.target_id.length > 0, `seed ${seed}: attack offered with no enemy left`);
    if (a.action_id === "attack") params.target_id = pick<any>(p.target_id, rnd()).id;
    if (a.action_id === "cast") {
      params.spell_id = pick<any>(p.spell_id, rnd()).id;
      if (p.target_id) params.target_id = pick<any>(p.target_id, rnd()).id;
    }
    try {
      last = kernel.call(acc, "act", { episode_id: ep, action_id: a.action_id, parameters: params, expected_turn: turn, request_id: rid() });
      turn = last.turn;
      // invariants
      check(last.character.hp >= 0, "hp < 0");
      check(last.character.hp <= last.character.max_hp, "hp > max_hp");
      check(last.character.mp >= 0, "mp < 0");
      if (last.progress.episode_complete) {
        outcomes.add(last.conclusion.outcome);
        break;
      }
    } catch (e) {
      if (!(e instanceof GameError)) throw e;
      // Domain errors must be non-mutating and of an expected kind.
      check(["INVALID_ACTION", "NEEDS_CLARIFICATION"].includes(e.code), `unexpected error ${e.code}`);
    }
  }
  check(last.progress.episode_complete, `seed ${seed} did not terminate`);
  check(turn <= s.maxTurns * 2, `seed ${seed}: ${turn} turns > 2 × maxTurns`);
  const sheet = (kernel.call(acc, "get_character", { character_id: chr }) as any).character;
  check(sheet.gold >= 0, "gold < 0");
  check(sheet.xp <= s.impactLimits.maxXp, "xp over the scenario limit");
  check(sheet.gold <= 10 + s.impactLimits.maxGold + 100, "gold over the scenario limit");
  check(sheet.hp >= 1, "hp < 1 after the adventure");
  const completed = kernel.sql.all("SELECT 1 FROM world_events WHERE type = 'episode.completed'");
  check(completed.length === 1, "episode.completed must be emitted exactly once");
  const row = kernel.sql.all<{ resolution_id: string; state: string }>("SELECT resolution_id, state FROM episodes WHERE episode_id = ?", ep)[0]!;
  const free = (JSON.parse(row.state) as { freeActions?: number }).freeActions ?? 0;
  return {
    outcome: last.conclusion.outcome as string,
    resolution: last.conclusion.title as string,
    resolutionId: row.resolution_id,
    turns: turn,
    /** turns that count toward the story budget (free actions without a check excluded) */
    storyTurns: turn - free,
  };
}
