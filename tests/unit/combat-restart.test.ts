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

describe("episodes stored in an enemy-less combat (before the fix)", () => {
  it("read as out of combat and can move on", async () => {
    const { makeKernel, newPlayer, newCharacter, rid } = await import("../helpers/world.js");
    const { kernel } = makeKernel();
    const acc = newPlayer(kernel);
    const chr = newCharacter(kernel, acc);
    const ep = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: "goblin_village", request_id: rid() }) as any;
    const row = kernel.sql.all<{ state: string }>("SELECT state FROM episodes WHERE episode_id = ?", ep.episode_id)[0]!;
    const st = JSON.parse(row.state);
    st.combat = { active: true, enemies: {} };
    kernel.sql.run("UPDATE episodes SET state = ? WHERE episode_id = ?", JSON.stringify(st), ep.episode_id);
    const ids = ((kernel.call(acc, "get_actions", { episode_id: ep.episode_id }) as any).actions as any[]).map((a) => a.action_id);
    expect(ids).not.toContain("attack");
    expect(ids).toContain("move");
    expect((kernel.call(acc, "observe", { episode_id: ep.episode_id }) as any).combat).toEqual({ active: false, enemies: [] });
    const r = kernel.call(acc, "act", {
      episode_id: ep.episode_id, action_id: "investigate", parameters: { target_id: "notice_board" }, expected_turn: ep.turn, request_id: rid(),
    }) as any;
    expect(r.turn).toBe(ep.turn + 1);
    const saved = JSON.parse(kernel.sql.all<{ state: string }>("SELECT state FROM episodes WHERE episode_id = ?", ep.episode_id)[0]!.state);
    expect(saved.combat.active).toBe(false);
  });
});
