import { describe, expect, it } from "vitest";
import { catalogOf, Kernel } from "@mcp-quest/kernel";
import { type CompiledScenario, compileScenario, evalCond, initialState, worldFactRefs } from "@mcp-quest/scenario-dsl";
import { eldiaWorld } from "@mcp-quest/world";
import silentBell from "../../world/scenarios/silent_bell.json" with { type: "json" };
import { compiled, newCharacter, newPlayer, rid } from "../helpers/world.js";
import { memorySql } from "../helpers/sqlite.js";

/** silent_bell with three extra chapel features gated by the new conditions. */
function probeSource() {
  const src = structuredClone(silentBell) as any;
  src.id = "cond_probe";
  src.title = "条件の確認";
  const chapel = src.nodes.find((n: any) => n.id === "chapel");
  chapel.targets.push(
    { id: "plaque", name: "記念の札", kind: "feature", description: "鐘が鳴った日の札。", visibleWhen: { worldFact: "fact_chapel_bell_rings" } },
    { id: "letter", name: "雛の覚え書き", kind: "feature", description: "雛の巣立ちの覚え書き。", visibleWhen: { knows: "fact_belfry_owls" } },
    {
      id: "blessing",
      name: "神官の祝福",
      kind: "feature",
      description: "親しい者にだけ示される祝福。",
      visibleWhen: { relationGte: { npc: "npc_father_alan", value: 5 } },
    },
  );
  return src;
}

async function probeKernel() {
  const r = await compileScenario(probeSource(), catalogOf(eldiaWorld));
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  const sql = memorySql();
  const kernel = new Kernel({ sql, world: eldiaWorld, scenarios: [...compiled.scenarios, r.scenario] });
  kernel.init();
  return { kernel, sql, probe: r.scenario };
}

const targetIds = (view: any) => (view.scene.targets as Array<{ id: string }>).map((t) => t.id);
const start = (kernel: Kernel, acc: string, chr: string) =>
  kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: "cond_probe", request_id: rid() }) as any;

describe("worldFact / knows / relationGte conditions", () => {
  it("snapshots world facts when the adventure starts", async () => {
    const { kernel, sql, probe } = await probeKernel();
    expect(worldFactRefs(probe)).toEqual(["fact_chapel_bell_rings"]);

    const a = newPlayer(kernel);
    const ca = newCharacter(kernel, a);
    const first = start(kernel, a, ca);
    expect(targetIds(first)).not.toContain("plaque");

    // someone else settles the bell while A is still playing
    sql.run(
      "INSERT INTO facts (id, text, status, visibility, established_at) VALUES ('fact_chapel_bell_rings', 'x', 'established', 'public', '2026-12-06T00:00:00Z')",
    );
    const during = kernel.call(a, "observe", { episode_id: first.episode_id }) as any;
    expect(targetIds(during)).not.toContain("plaque");

    // a later adventure sees the new canon
    const b = newPlayer(kernel);
    const cb = newCharacter(kernel, b);
    expect(targetIds(start(kernel, b, cb))).toContain("plaque");
  });

  it("does not treat a superseded or personal fact as canon", async () => {
    const { kernel, sql } = await probeKernel();
    sql.run(
      "INSERT INTO facts (id, text, status, visibility, established_at) VALUES ('fact_chapel_bell_rings', 'x', 'personal', 'public', '2026-12-06T00:00:00Z')",
    );
    const a = newPlayer(kernel);
    expect(targetIds(start(kernel, a, newCharacter(kernel, a)))).not.toContain("plaque");
  });

  it("evaluates what the character knows live", async () => {
    const { kernel, sql } = await probeKernel();
    const a = newPlayer(kernel);
    const ca = newCharacter(kernel, a);
    const s = start(kernel, a, ca);
    expect(targetIds(s)).not.toContain("letter");
    sql.run(
      "INSERT INTO facts (id, text, status, visibility, established_at) VALUES ('fact_belfry_owls', 'x', 'personal', 'public', '2026-12-06T00:00:00Z')",
    );
    sql.run("INSERT INTO knowledge (character_id, fact_id, learned_event_id) VALUES (?, 'fact_belfry_owls', 'ev_test')", ca);
    expect(targetIds(kernel.call(a, "observe", { episode_id: s.episode_id }))).toContain("letter");
    // another character does not
    const b = newPlayer(kernel);
    expect(targetIds(start(kernel, b, newCharacter(kernel, b)))).not.toContain("letter");
  });

  it("evaluates relations through the host", () => {
    const st = initialState({ initialNode: "x", clocks: [] } as unknown as CompiledScenario);
    const host = (rel: number) => ({ turn: () => 0, hasItem: () => false, relation: (npc: string) => (npc === "npc_father_alan" ? rel : 0) });
    const cond = { relationGte: { npc: "npc_father_alan", value: 5 } };
    expect(evalCond(cond, st, host(4))).toBe(false);
    expect(evalCond(cond, st, host(5))).toBe(true);
    // hosts without relation/knowledge support evaluate to false, never throw
    expect(evalCond(cond, st, { turn: () => 0, hasItem: () => false })).toBe(false);
    expect(evalCond({ knows: "fact_belfry_owls" }, st, { turn: () => 0, hasItem: () => false })).toBe(false);
    // older episodes without a snapshot see no world facts
    expect(evalCond({ worldFact: "fact_chapel_bell_rings" }, st, host(0))).toBe(false);
  });
});

describe("compiler checks for the new conditions", () => {
  const compile = (mutate: (src: any) => void) => {
    const src = probeSource();
    mutate(src);
    return compileScenario(src, catalogOf(eldiaWorld));
  };

  it("rejects unknown facts and NPCs", async () => {
    const r = await compile((src) => {
      const chapel = src.nodes.find((n: any) => n.id === "chapel");
      chapel.targets.find((t: any) => t.id === "plaque").visibleWhen = { worldFact: "fact_nope" };
      chapel.targets.find((t: any) => t.id === "letter").visibleWhen = { knows: "fact_nope2" };
      chapel.targets.find((t: any) => t.id === "blessing").visibleWhen = { relationGte: { npc: "npc_nobody", value: 1 } };
    });
    const text = JSON.stringify(r);
    expect(r.ok).toBe(false);
    expect(text).toContain("unknown fact fact_nope");
    expect(text).toContain("unknown fact fact_nope2");
    expect(text).toContain("unknown npc npc_nobody");
  });

  it("requires a success that every player can reach", async () => {
    const r = await compile((src) => {
      for (const res of src.resolutions)
        if (res.outcome === "success") res.when = { all: [res.when, { worldFact: "fact_chapel_bell_rings" }] };
    });
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).toContain("does not depend on world facts, knowledge or relations");

    const ok = await compile((src) => {
      const res = src.resolutions.find((x: any) => x.outcome === "success");
      res.when = { all: [res.when, { not: { worldFact: "fact_chapel_bell_rings" } }] };
    });
    expect(ok.ok).toBe(true);
  });
});
