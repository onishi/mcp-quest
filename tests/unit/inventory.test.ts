import { describe, expect, it } from "vitest";
import { NEWCOMER_TARGETS } from "../../packages/kernel/src/kernel.js";
import { makeKernel, newPlayer, rid } from "../helpers/world.js";

function world() {
  let now = new Date("2026-12-10T03:00:00Z");
  const { kernel } = makeKernel({ now: () => now });
  return { kernel, setNow: (d: Date) => (now = d) };
}

describe("scenario inventory (phase 4, 4-1)", () => {
  it("counts what a brand-new character can start, per region, and the adventures started that day", () => {
    const { kernel, setNow } = world();
    const acc = newPlayer(kernel);
    const chr = (kernel.call(acc, "create_character", { name: "テスト", race: "human", class: "warrior", request_id: rid() }) as any).character.character_id;
    kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: "silent_bell", request_id: rid() });
    expect(() => kernel.dailyInventory("2026-12-10")).toThrow(); // not finished yet
    setNow(new Date("2026-12-11T03:00:00Z"));
    const r = kernel.dailyInventory("2026-12-10") as any;
    expect(r.regions.riefen.newcomer).toEqual(expect.arrayContaining(["silent_bell", "missing_herbalist", "goblin_village"]));
    expect(r.regions.riefen.newcomer).not.toContain("escort_herbs");
    expect(r.regions.riefen.repeatable).toEqual(["escort_herbs", "escort_pilgrim", "escort_wagon"]);
    expect(r.regions.riefen.newcomer).not.toContain("gord_trail"); // needs a canon fact
    expect(r.regions.weide.newcomer).toEqual(["weide_road"]); // the rest opens with the road
    expect(r.below_target).toEqual([]);
    expect(r.started).toEqual({ total: 1, by_scenario: { silent_bell: 1 } });
    expect(kernel.dailyInventory("2026-12-10")).toMatchObject({ replayed: true, started: { total: 1 } });
  });

  it("flags the region when canon and lost NPCs leave fewer newcomer adventures than the target", () => {
    const { kernel, setNow } = world();
    setNow(new Date("2026-12-11T03:00:00Z"));
    const total = (kernel.dailyInventory("2026-12-10") as any).regions.riefen.newcomer.length as number;
    expect(total).toBeGreaterThanOrEqual(NEWCOMER_TARGETS.riefen!);
    // Remove the NPCs the Riefen entry adventures depend on, until fewer than the target remain.
    for (const npc of ["npc_elena", "npc_old_wen", "npc_rolf", "npc_marta", "npc_gord", "npc_grik", "npc_alan", "npc_bran", "npc_kass", "npc_hilda"])
      kernel.sql.run("UPDATE entities SET status = 'missing' WHERE id = ?", npc);
    setNow(new Date("2026-12-12T03:00:00Z"));
    const r = kernel.dailyInventory("2026-12-11") as any;
    expect(r.regions.riefen.closed.length).toBeGreaterThan(0);
    expect(r.below_target).toEqual([{ region: "riefen", target: 3, have: r.regions.riefen.newcomer.length }]);
    expect(r.regions.riefen.newcomer.length).toBeLessThan(3);
  });
});
