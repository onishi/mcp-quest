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

  it("the compiler rejects a repeatable scenario that changes the world", async () => {
    const src = structuredClone(escortHerbs) as any;
    src.resolutions[0].worldEffects = [{ op: "set_fact", fact: "fact_highway_bandits_driven" }];
    const r = await compileScenario(src, catalogOf(eldiaWorld));
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).toContain("a repeatable scenario must not change the world");
  });
});
