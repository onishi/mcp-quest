import { describe, expect, it } from "vitest";
import type { Kernel } from "@mcp-quest/kernel";
import { makeKernel, newCharacter, newPlayer, rid } from "../helpers/world.js";

const establish = (kernel: Kernel, id: string) =>
  kernel.sql.run(
    "INSERT OR REPLACE INTO facts (id, text, status, visibility, established_at) VALUES (?, 'x', 'established', 'public', '2026-12-01T00:00:00Z')",
    id,
  );
const status = (kernel: Kernel, id: string) => kernel.consoleSnapshot().facts.find((f) => f.id === id)?.status;

/** Stand-in for a successful dice check: the checks themselves are covered by the random simulation. */
function setFlag(kernel: Kernel, episodeId: string, flag: string) {
  const row = kernel.sql.all<{ state: string }>("SELECT state FROM episodes WHERE episode_id = ?", episodeId)[0]!;
  const st = JSON.parse(row.state);
  st.flags.push(flag);
  kernel.sql.run("UPDATE episodes SET state = ? WHERE episode_id = ?", JSON.stringify(st), episodeId);
}

function start(kernel: Kernel) {
  const acc = newPlayer(kernel);
  const chr = newCharacter(kernel, acc);
  const available = () =>
    ((kernel.call(acc, "get_adventures", { character_id: chr }) as any).adventures as any[]).find((a) => a.adventure_id === "weide_flood")?.available;
  const begin = () => {
    const s = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: "weide_flood", request_id: rid() }) as any;
    let turn = s.turn as number;
    const go = (action_id: string, parameters: Record<string, string> = {}) => {
      const r = kernel.call(acc, "act", { episode_id: s.episode_id, action_id, parameters, expected_turn: turn, request_id: rid() }) as any;
      turn = r.turn;
      return r;
    };
    const actions = () => JSON.stringify(kernel.call(acc, "get_actions", { episode_id: s.episode_id }));
    return { s, go, actions };
  };
  return { available, begin };
}

describe("weide_flood (増水の夜)", () => {
  it("opens with any ending of weide_bridge", () => {
    const { kernel } = makeKernel();
    expect(start(kernel).available()).toBe(false);
    for (const f of ["fact_weide_bridge_at_ford", "fact_weide_ferry_kept", "fact_greta_left_ferry"]) {
      const { kernel: k } = makeKernel();
      establish(k, f);
      expect(start(k).available(), f).toBe(true);
    }
  });

  it("ferry kept: Greta takes the ferry out; leaving the horses saves the people and loses the coach", () => {
    const { kernel } = makeKernel();
    establish(kernel, "fact_weide_ferry_kept");
    const { go, actions } = start(kernel).begin();
    go("talk", { target_id: "nele" });
    go("move", { to: "bank" });
    expect(actions()).not.toContain("piers");
    go("talk", { target_id: "greta" });
    go("interact", { target_id: "boat", option_id: "cross_with_greta" });
    go("move", { to: "sandbar" });
    go("talk", { target_id: "oskar" });
    go("interact", { target_id: "passengers", option_id: "ferry_people" });
    const end = go("interact", { target_id: "oskar", option_id: "leave_now" });
    expect(end.conclusion.title).toBe("流された馬車");
    expect(status(kernel, "fact_weide_flood_coach_lost")).toBe("established");
  });

  it("Greta left the ferry: pleading brings her out once more; saving the horses saves everyone", () => {
    const { kernel } = makeKernel();
    establish(kernel, "fact_greta_left_ferry");
    const { s, go, actions } = start(kernel).begin();
    go("move", { to: "bank" });
    expect(actions()).toContain("beached");
    go("talk", { target_id: "greta" });
    go("talk", { target_id: "greta", approach: "persuade" });
    go("move", { to: "sandbar" });
    go("interact", { target_id: "passengers", option_id: "ferry_people" });
    setFlag(kernel, s.episode_id, "horses_safe");
    const end = go("interact", { target_id: "oskar", option_id: "return_all" });
    expect(end.conclusion.title).toBe("ハンナとルッツ");
    expect(status(kernel, "fact_weide_flood_all_saved")).toBe("established");
  });

  it("ford bridge: the half-built piers are a way across", () => {
    const { kernel } = makeKernel();
    establish(kernel, "fact_weide_bridge_at_ford");
    const { go, actions } = start(kernel).begin();
    go("move", { to: "bank" });
    expect(actions()).toContain("piers");
    expect(actions()).not.toContain("beached");
  });
});
