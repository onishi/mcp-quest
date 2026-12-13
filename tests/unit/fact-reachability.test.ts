import { describe, expect, it } from "vitest";
import { compileWorld } from "@mcp-quest/kernel";
import { eldiaWorld, type WorldDef } from "@mcp-quest/world";
import { factReachability } from "../../scripts/fact-reachability.js";
import { compiled } from "../helpers/world.js";

const byId = (id: string) => eldiaWorld.scenarios.find((s: any) => s.id === id) as any;

describe("fact reachability (design §4 C2)", () => {
  it("every shipped scenario can start in some world", () => {
    const r = factReachability(eldiaWorld, compiled.scenarios);
    expect(r.deadScenarios).toEqual([]);
    expect(r.deadWorldFactConditions).toEqual([]);
    // Sequels and aftermaths open through endings of other scenarios.
    for (const f of ["fact_gord_seeks_friend", "fact_weide_road_open", "fact_weide_ferry_kept"]) expect(r.reachableFacts.has(f)).toBe(true);
  });

  it("finds a sequel whose required fact no ending sets, and the sequels behind it", async () => {
    const orphan = { ...byId("weide_ledger"), id: "orphan", eligibility: { requiresFacts: ["fact_tobi_lost"] } };
    // weide_flood needs a weide_bridge ending; make weide_bridge depend on the orphan's (missing) fact too.
    const bridge = { ...byId("weide_bridge"), eligibility: { requiresFacts: ["fact_tobi_lost"] } };
    const world: WorldDef = {
      ...eldiaWorld,
      scenarios: [...eldiaWorld.scenarios.filter((s: any) => s.id !== "weide_bridge"), bridge, orphan],
    };
    const { scenarios } = await compileWorld(world);
    const r = factReachability(world, scenarios);
    // Greta can no longer quit, so the ferry never becomes vacant and its successor adventure is dead too (4-3).
    expect(r.deadScenarios.sort()).toEqual(["orphan", "weide_bridge", "weide_ferry_successor", "weide_flood"]);
    expect(r.reachableFacts.has("fact_weide_ferry_kept")).toBe(false);
    expect(r.deadVariants).toContainEqual({ owner: "npc_greta", fact: "fact_weide_ferry_kept" });
  });
});
