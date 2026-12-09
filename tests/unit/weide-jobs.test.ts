import { describe, expect, it } from "vitest";
import type { Kernel } from "@mcp-quest/kernel";
import { makeKernel, newCharacter, newPlayer, rid } from "../helpers/world.js";

const JOBS = ["weide_job_peddler", "weide_job_courier", "weide_job_horses"];

const establish = (kernel: Kernel, id: string) =>
  kernel.sql.run(
    "INSERT OR REPLACE INTO facts (id, text, status, visibility, established_at) VALUES (?, 'x', 'established', 'public', '2026-12-01T00:00:00Z')",
    id,
  );

/** Stand-in for a successful dice check: the checks themselves are covered by the random simulation. */
function setFlag(kernel: Kernel, episodeId: string, flag: string) {
  const row = kernel.sql.all<{ state: string }>("SELECT state FROM episodes WHERE episode_id = ?", episodeId)[0]!;
  const st = JSON.parse(row.state);
  st.flags.push(flag);
  kernel.sql.run("UPDATE episodes SET state = ? WHERE episode_id = ?", JSON.stringify(st), episodeId);
}

function run(kernel: Kernel, acc: string, chr: string, adventure: string) {
  const s = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: adventure, request_id: rid() }) as any;
  expect(s.scene.name).toBe("冒険者ギルド ヴァイデ支部");
  let turn = s.turn as number;
  const go = (action_id: string, parameters: Record<string, string> = {}) => {
    const r = kernel.call(acc, "act", { episode_id: s.episode_id, action_id, parameters, expected_turn: turn, request_id: rid() }) as any;
    turn = r.turn;
    return r;
  };
  const tip = go("talk", { target_id: "clerk" });
  expect(JSON.stringify(tip)).toContain("ロッテ");
  go("move", { to: "road" });
  go("move", { to: "obstacle" });
  expect(() => go("move", { to: "destination" })).toThrow();
  setFlag(kernel, s.episode_id, "way_clear");
  go("move", { to: "destination" });
  return go("talk", { target_id: "client" });
}

describe("Weide repeatable escort jobs", () => {
  it("open with the Weide road, repeat, and never change the world", () => {
    let now = new Date("2026-12-09T00:00:00Z");
    const { kernel } = makeKernel({ now: () => now });
    const acc = newPlayer(kernel);
    const chr = newCharacter(kernel, acc);
    const listed = () => (kernel.call(acc, "get_adventures", { character_id: chr }) as any).adventures as any[];
    for (const id of JOBS) expect(listed().find((a) => a.adventure_id === id)?.available, id).toBe(false);
    establish(kernel, "fact_weide_road_open");
    const factsBefore = JSON.stringify(kernel.consoleSnapshot().facts);
    for (const id of [...JOBS, JOBS[0]!]) {
      now = new Date(now.getTime() + 2 * 86_400_000);
      const end = run(kernel, acc, chr, id);
      expect(end.conclusion.title, id).toBe("無事に到着");
      expect(end.conclusion.world_changes, id).toEqual([]);
      expect(listed().find((a) => a.adventure_id === id)?.available, id).toBe(true);
    }
    expect(JSON.stringify(kernel.consoleSnapshot().facts)).toBe(factsBefore);
  });
});
