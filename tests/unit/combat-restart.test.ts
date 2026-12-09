import { describe, expect, it } from "vitest";
import { applyEffects, emptyOutput, initialState, markDefeated } from "@mcp-quest/scenario-dsl";
import { compiled } from "../helpers/world.js";

// ruins_door restarts the skeleton fight when the grave is desecrated, even if the
// skeletons were already beaten earlier (found by the random-policy report, seed 169).
const s = compiled.scenarios.find((x) => x.id === "ruins_door")!;
const host = { spawnEnemy: (id: string) => ({ id, hp: 5 }) } as any;

describe("start_combat with enemies already defeated", () => {
  it("does not start a fight with nobody in it", () => {
    const st = initialState(s);
    const out = emptyOutput();
    applyEffects(s, st, host, [{ op: "start_combat", enemies: ["skel_a", "skel_b"] }], out);
    expect(st.combat.active).toBe(true);
    markDefeated(st, "skel_a", out);
    markDefeated(st, "skel_b", out);
    expect(st.combat.active).toBe(false);
    const again = emptyOutput();
    applyEffects(s, st, host, [{ op: "start_combat", enemies: ["skel_a", "skel_b"] }], again);
    expect(st.combat).toEqual({ active: false, enemies: {} });
    expect(again.combatStarted).toEqual([]);
  });

  it("still fights the ones left standing", () => {
    const st = initialState(s);
    const out = emptyOutput();
    applyEffects(s, st, host, [{ op: "start_combat", enemies: ["skel_a", "skel_b"] }], out);
    markDefeated(st, "skel_a", out);
    applyEffects(s, st, host, [{ op: "end_combat" }], out);
    applyEffects(s, st, host, [{ op: "start_combat", enemies: ["skel_a", "skel_b"] }], out);
    expect(st.combat.active).toBe(true);
    expect(Object.keys(st.combat.enemies)).toEqual(["skel_b"]);
  });
});
