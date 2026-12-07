import { describe, expect, it } from "vitest";
import type { Kernel } from "@mcp-quest/kernel";
import { eldiaWorld } from "@mcp-quest/world";
import { makeKernel, newCharacter, newPlayer, rid } from "../helpers/world.js";

const establish = (kernel: Kernel, id: string) =>
  kernel.sql.run(
    "INSERT OR REPLACE INTO facts (id, text, status, visibility, established_at) VALUES (?, 'x', 'established', 'public', '2026-12-01T00:00:00Z')",
    id,
  );

const status = (kernel: Kernel, id: string) => kernel.consoleSnapshot().facts.find((f) => f.id === id)?.status;

function start(kernel: Kernel) {
  const acc = newPlayer(kernel);
  const chr = newCharacter(kernel, acc);
  const s = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: "weide_road", request_id: rid() }) as any;
  let turn = s.turn as number;
  const go = (action_id: string, parameters: Record<string, string> = {}) => {
    const r = kernel.call(acc, "act", { episode_id: s.episode_id, action_id, parameters, expected_turn: turn, request_id: rid() }) as any;
    turn = r.turn;
    return r;
  };
  const actions = () => JSON.stringify(kernel.call(acc, "get_actions", { episode_id: s.episode_id }));
  return { s, go, actions };
}

describe("world definition split by region", () => {
  it("keeps every Riefen place first and adds the Weide region after it", () => {
    const regions = eldiaWorld.locations.map((l) => l.region);
    expect(regions.indexOf("weide")).toBeGreaterThan(regions.lastIndexOf("riefen"));
    expect(eldiaWorld.locations.filter((l) => l.region === "weide")).toHaveLength(6);
    for (const n of eldiaWorld.npcs) expect(eldiaWorld.locations.some((l) => l.id === n.location), n.id).toBe(true);
    expect(new Set(eldiaWorld.facts.map((f) => f.id)).size).toBe(eldiaWorld.facts.length);
  });
});

describe("weide_road (ヴァイデへの郵便馬車)", () => {
  it("bandits driven: the road is clear, and three reasons keep the branch without a roll", () => {
    const { kernel } = makeKernel();
    establish(kernel, "fact_highway_bandits_driven");
    establish(kernel, "fact_chapel_bell_rings");
    const { go, actions } = start(kernel);
    go("talk", { target_id: "marta" });
    go("move", { to: "highway" });
    expect(actions()).not.toContain("leader");
    go("investigate", { target_id: "camp" });
    go("move", { to: "ferry" });
    go("interact", { target_id: "greta", option_id: "wait" });
    go("move", { to: "office" });
    go("talk", { target_id: "veit" });
    go("use_item", { item_id: "branch_report", target_id: "veit" });
    go("talk", { target_id: "oskar_w" });
    expect(actions()).not.toContain("keep_branch");
    go("interact", { target_id: "veit", option_id: "deed_bell" });
    const end = go("interact", { target_id: "veit", option_id: "keep_branch" });
    expect(end.conclusion.title).toBe("記録に残らない仕事");
    expect(status(kernel, "fact_weide_road_open")).toBe("established");
    expect(status(kernel, "fact_riefen_branch_kept")).toBe("established");
  });

  it("bandits still about: paying the toll opens the road; noticing Veit's badge is a reason; annexing is always possible", () => {
    const { kernel } = makeKernel();
    const { go, actions } = start(kernel);
    go("talk", { target_id: "marta" });
    go("move", { to: "highway" });
    expect(() => go("move", { to: "ferry" })).toThrow();
    go("talk", { target_id: "leader" });
    kernel.sql.run("UPDATE components SET value = json_set(value, '$.gold', 50) WHERE component_type = 'wallet'");
    go("interact", { target_id: "leader", option_id: "pay_toll" });
    go("move", { to: "ferry" });
    go("interact", { target_id: "greta", option_id: "wait" });
    go("move", { to: "office" });
    go("investigate", { target_id: "veit" });
    go("talk", { target_id: "veit", approach: "persuade" });
    expect(actions()).toContain("annex_branch");
    const end = go("interact", { target_id: "veit", option_id: "annex_branch" });
    expect(end.conclusion.title).toBe("出張所の看板");
    expect(status(kernel, "fact_riefen_branch_annexed")).toBe("established");
    expect(status(kernel, "fact_weide_road_open")).toBe("established");
  });

  it("Marta's variant for the branch's fate shows elsewhere, but not while weide_road itself is played", () => {
    const { kernel } = makeKernel();
    establish(kernel, "fact_riefen_branch_annexed");
    const profileIn = (adventure_id: string) => {
      const acc = newPlayer(kernel);
      const chr = newCharacter(kernel, acc);
      const s = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id, request_id: rid() }) as any;
      return (kernel.call(acc, "inspect", { episode_id: s.episode_id, target_id: "marta" }) as any).public_profile as string;
    };
    expect(profileIn("escort_herbs")).toContain("出張所長");
    expect(profileIn("weide_road")).not.toContain("出張所長");
  });
});
