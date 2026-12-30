import { describe, expect, it } from "vitest";
import { catalogOf, type Kernel } from "@mcp-quest/kernel";
import { compileScenario } from "@mcp-quest/scenario-dsl";
import { eldiaWorld } from "@mcp-quest/world";
import escortHerbs from "../../world/scenarios/escort_herbs.json" with { type: "json" };
import { makeKernel, newCharacter, newPlayer, rid } from "../helpers/world.js";

const ESCORTS = ["escort_herbs", "escort_pilgrim", "escort_wagon"];

/** Stand-in for a successful dice check: the checks themselves are covered by the random simulation. */
function setFlag(kernel: Kernel, episodeId: string, flag: string) {
  const row = kernel.sql.all<{ state: string }>("SELECT state FROM episodes WHERE episode_id = ?", episodeId)[0]!;
  const st = JSON.parse(row.state);
  st.flags.push(flag);
  kernel.sql.run("UPDATE episodes SET state = ? WHERE episode_id = ?", JSON.stringify(st), episodeId);
}

function run(kernel: Kernel, acc: string, chr: string, adventure: string) {
  const s = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: adventure, request_id: rid() }) as any;
  let turn = s.turn as number;
  const go = (action_id: string, parameters: Record<string, string> = {}) => {
    const r = kernel.call(acc, "act", { episode_id: s.episode_id, action_id, parameters, expected_turn: turn, request_id: rid() }) as any;
    turn = r.turn;
    return r;
  };
  go("talk", { target_id: "marta" });
  go("move", { to: "road" });
  go("move", { to: "obstacle" });
  expect(() => go("move", { to: "destination" })).toThrow();
  setFlag(kernel, s.episode_id, "way_clear");
  go("move", { to: "destination" });
  return go("talk", { target_id: "client" });
}

describe("repeatable escort jobs", () => {
  it("can be played again and again by the same character, and never change the world", () => {
    // one adventure a day: repeatable jobs still use the account's adventure credits
    let now = new Date("2026-12-07T00:00:00Z");
    const { kernel } = makeKernel({ now: () => now });
    const acc = newPlayer(kernel);
    const chr = newCharacter(kernel, acc);
    const factsBefore = JSON.stringify(kernel.consoleSnapshot().facts);
    for (const id of [...ESCORTS, ESCORTS[0]!]) {
      now = new Date(now.getTime() + 2 * 86_400_000);
      const end = run(kernel, acc, chr, id);
      expect(end.conclusion.title, id).toBe("無事に到着");
      expect(end.conclusion.world_changes, id).toEqual([]);
      const listed = (kernel.call(acc, "get_adventures", { character_id: chr }) as any).adventures as any[];
      expect(listed.find((a) => a.adventure_id === id)?.available, id).toBe(true);
    }
    expect(JSON.stringify(kernel.consoleSnapshot().facts)).toBe(factsBefore);
  });

  it.each(["way_clear", "both_wolves"])("Yohan's new conversation is gated and once-only (%s)", (route) => {
    const { kernel } = makeKernel();
    const acc = newPlayer(kernel);
    const chr = newCharacter(kernel, acc);
    const s = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: "escort_herbs", request_id: rid() }) as any;
    let turn = s.turn as number;
    const go = (action_id: string, parameters: Record<string, string> = {}) => {
      const r = kernel.call(acc, "act", { episode_id: s.episode_id, action_id, parameters, expected_turn: turn, request_id: rid() }) as any;
      turn = r.turn;
      return r;
    };
    const state = () => JSON.parse(kernel.sql.all<{ state: string }>("SELECT state FROM episodes WHERE episode_id = ?", s.episode_id)[0]!.state);
    // Stand in for combat results, like setFlag above; all dialogue and movement use player actions.
    const setDefeated = (defeated: string[]) => {
      const st = state();
      st.defeated = defeated;
      kernel.sql.run("UPDATE episodes SET state = ? WHERE episode_id = ?", JSON.stringify(st), s.episode_id);
    };
    const text = "「助かりました……本当に恐ろしかった。さあ、商隊が出発してしまう前に峠へ急ぎましょう」ヨハンは胸をなでおろした。";
    const factsBefore = JSON.stringify(kernel.consoleSnapshot().facts);

    expect(go("talk", { target_id: "client" }).narration).not.toContain(text);
    go("move", { to: "road" });
    expect(go("talk", { target_id: "client" }).narration).not.toContain(text);
    go("move", { to: "obstacle" });
    expect(go("talk", { target_id: "client" }).narration).not.toContain(text);
    expect(() => go("move", { to: "destination" })).toThrow();
    if (route === "way_clear") {
      setFlag(kernel, s.episode_id, "way_clear");
    } else {
      setDefeated(["wolf_a"]);
      expect(go("talk", { target_id: "client" }).narration).not.toContain(text);
      expect(() => go("move", { to: "destination" })).toThrow();
      setDefeated(["wolf_a", "wolf_b"]);
    }

    const before = state();
    const dialogue = go("talk", { target_id: "client" });
    expect(dialogue.narration).toEqual([text]);
    expect(dialogue.result).toEqual({ checks: [], combat: [] });
    expect(dialogue.changes).toEqual({});
    expect(dialogue.progress.episode_complete).toBe(false);
    expect(state()).toMatchObject({ node: before.node, flags: before.flags, defeated: before.defeated, clocks: before.clocks });
    expect(state().usedTriggers).toContain("t_client_after_wolves");
    expect(go("talk", { target_id: "client" }).narration).not.toContain(text);

    go("move", { to: "destination" });
    const end = go("talk", { target_id: "client" });
    expect(end.conclusion).toMatchObject({ title: "無事に到着", rewards: { xp: 25, gold: 15 }, world_changes: [] });
    expect(end.narration).not.toContain(text);
    expect(JSON.stringify(kernel.consoleSnapshot().facts)).toBe(factsBefore);
  });

  it("the compiler rejects a repeatable scenario that changes the world", async () => {
    const src = structuredClone(escortHerbs) as any;
    src.resolutions[0].worldEffects = [{ op: "set_fact", fact: "fact_highway_bandits_driven" }];
    const r = await compileScenario(src, catalogOf(eldiaWorld));
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).toContain("a repeatable scenario must not change the world");
  });
});
