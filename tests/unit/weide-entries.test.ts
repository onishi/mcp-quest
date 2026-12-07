import { describe, expect, it } from "vitest";
import type { Kernel } from "@mcp-quest/kernel";
import { makeKernel, newCharacter, newPlayer, rid } from "../helpers/world.js";

const establish = (kernel: Kernel, id: string) =>
  kernel.sql.run(
    "INSERT OR REPLACE INTO facts (id, text, status, visibility, established_at) VALUES (?, 'x', 'established', 'public', '2026-12-01T00:00:00Z')",
    id,
  );
const status = (kernel: Kernel, id: string) => kernel.consoleSnapshot().facts.find((f) => f.id === id)?.status;

function player(kernel: Kernel) {
  const acc = newPlayer(kernel);
  const chr = newCharacter(kernel, acc);
  return {
    available: (id: string) =>
      ((kernel.call(acc, "get_adventures", { character_id: chr }) as any).adventures as any[]).find((a) => a.adventure_id === id)?.available,
    start(adventure_id: string) {
      const s = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id, request_id: rid() }) as any;
      let turn = s.turn as number;
      const go = (action_id: string, parameters: Record<string, string> = {}) => {
        const r = kernel.call(acc, "act", { episode_id: s.episode_id, action_id, parameters, expected_turn: turn, request_id: rid() }) as any;
        turn = r.turn;
        return r;
      };
      const actions = () => JSON.stringify(kernel.call(acc, "get_actions", { episode_id: s.episode_id }));
      return { s, go, actions };
    },
  };
}

describe("Weide entries open with the coach road", () => {
  it("are closed until fact_weide_road_open is canon", () => {
    const { kernel } = makeKernel();
    const p = player(kernel);
    expect(p.available("weide_ledger")).toBe(false);
    expect(p.available("weide_bridge")).toBe(false);
    establish(kernel, "fact_weide_road_open");
    expect(p.available("weide_ledger")).toBe(true);
    expect(p.available("weide_bridge")).toBe(true);
  });
});

describe("weide_ledger (問屋の裏帳簿)", () => {
  it("two independent clues plus the spared carts lead to the truth without a roll; amends found the small traders' section", () => {
    const { kernel } = makeKernel();
    establish(kernel, "fact_weide_road_open");
    const { go, actions } = player(kernel).start("weide_ledger");
    go("talk", { target_id: "ida" });
    go("move", { to: "town" });
    go("talk", { target_id: "nele" });
    go("move", { to: "ferry" });
    expect(actions()).toContain("collector");
    go("talk", { target_id: "greta" });
    go("move", { to: "market" });
    expect(actions()).not.toContain("demand_amends");
    go("talk", { target_id: "ulrich" });
    const end = go("interact", { target_id: "ulrich", option_id: "demand_amends" });
    expect(end.conclusion.title).toBe("小さな行商人の部");
    expect(status(kernel, "fact_weide_small_traders_guild")).toBe("established");
  });

  it("in a world where the bandits were driven off, the collector is gone and Greta says the payments stopped", () => {
    const { kernel } = makeKernel();
    establish(kernel, "fact_weide_road_open");
    establish(kernel, "fact_highway_bandits_driven");
    const { go, actions } = player(kernel).start("weide_ledger");
    go("move", { to: "ferry" });
    expect(actions()).not.toContain("collector");
    go("talk", { target_id: "greta" });
    const r = go("talk", { target_id: "greta" });
    expect(JSON.stringify(r)).toContain("このところ見ない");
  });
});

describe("weide_bridge (抜かれる杭)", () => {
  it("the knot names Greta, her story leads to the rock ford, and the bridge moves there without a roll", () => {
    const { kernel } = makeKernel();
    establish(kernel, "fact_weide_road_open");
    const { go } = player(kernel).start("weide_bridge");
    go("talk", { target_id: "joachim" });
    go("move", { to: "ferry" });
    go("investigate", { target_id: "stakes" });
    go("talk", { target_id: "greta" });
    go("move", { to: "upstream" });
    go("investigate", { target_id: "riverbed" });
    go("move", { to: "ferry" });
    go("move", { to: "town" });
    const end = go("talk", { target_id: "joachim" });
    expect(end.conclusion.title).toBe("一枚岩の上の橋");
    expect(status(kernel, "fact_weide_bridge_at_ford")).toBe("established");
  });

  it("reporting Greta ends her ferry", () => {
    const { kernel } = makeKernel();
    establish(kernel, "fact_weide_road_open");
    const { go } = player(kernel).start("weide_bridge");
    go("move", { to: "ferry" });
    go("investigate", { target_id: "stakes" });
    go("move", { to: "town" });
    const end = go("interact", { target_id: "joachim", option_id: "report_greta" });
    expect(end.conclusion.title).toBe("弁償金");
    expect(status(kernel, "fact_greta_left_ferry")).toBe("established");
  });
});
