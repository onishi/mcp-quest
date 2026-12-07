import { describe, expect, it } from "vitest";
import type { Kernel } from "@mcp-quest/kernel";
import { makeKernel, newCharacter, newPlayer, rid } from "../helpers/world.js";

const establish = (kernel: Kernel, id: string) =>
  kernel.sql.run(
    "INSERT OR REPLACE INTO facts (id, text, status, visibility, established_at) VALUES (?, 'x', 'established', 'public', '2026-12-01T00:00:00Z')",
    id,
  );

function session(kernel: Kernel) {
  const acc = newPlayer(kernel);
  const chr = newCharacter(kernel, acc);
  const listed = () => (kernel.call(acc, "get_adventures", { character_id: chr }) as any).adventures as any[];
  return {
    available: (id: string) => listed().find((a) => a.adventure_id === id)?.available,
    start() {
      const s = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: "goblin_aftermath", request_id: rid() }) as any;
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

const status = (kernel: Kernel, id: string) => kernel.consoleSnapshot().facts.find((f) => f.id === id)?.status;

describe("goblin canon swaps goblin_village for its aftermath", () => {
  it("goblin_village is open until a goblin ending is canon; the aftermath opens with any of them", () => {
    const { kernel } = makeKernel();
    const before = session(kernel);
    expect(before.available("goblin_village")).toBe(true);
    expect(before.available("goblin_aftermath")).toBe(false);
    for (const fact of ["fact_goblins_relocated", "fact_goblin_truce", "fact_goblins_driven_out"]) {
      const { kernel: k } = makeKernel();
      establish(k, fact);
      const p = session(k);
      expect(p.available("goblin_village"), fact).toBe(false);
      expect(p.available("goblin_aftermath"), fact).toBe(true);
    }
  });
});

describe("goblin_aftermath (鉱山の糸)", () => {
  it("relocated: Grik's settlement is reachable and the goblins help seal the shaft without a roll", () => {
    const { kernel } = makeKernel();
    establish(kernel, "fact_goblins_relocated");
    const { go } = session(kernel).start();
    go("talk", { target_id: "rolf" });
    go("move", { to: "smithy" });
    go("talk", { target_id: "bran" });
    go("move", { to: "square" });
    go("move", { to: "forest_edge" });
    go("talk", { target_id: "grik" });
    go("move", { to: "mine_entrance" });
    go("move", { to: "gallery" });
    go("move", { to: "shaft" });
    const end = go("interact", { target_id: "timbers", option_id: "seal_with_goblins" });
    expect(end.conclusion.title).toBe("岩の約束");
    expect(status(kernel, "fact_mine_shaft_sealed")).toBe("established");
  });

  it("truce: Grik is at the mine entrance; without the settlement the forest path stays closed", () => {
    const { kernel } = makeKernel();
    establish(kernel, "fact_goblin_truce");
    const { s, go } = session(kernel).start();
    expect(() => go("move", { to: "forest_edge" })).toThrow(/何もない/);
    go("move", { to: "mine_entrance" });
    expect(JSON.stringify(go("talk", { target_id: "grik" }))).toContain("クイ、タオレタ");
    expect(s.scene.targets.map((t: any) => t.id)).not.toContain("grik");
  });

  it("driven out: an abandoned goblin child can be taken to safety, then Bran's keystone seals the shaft", () => {
    const { kernel } = makeKernel();
    establish(kernel, "fact_goblins_driven_out");
    const { go, actions } = session(kernel).start();
    go("move", { to: "smithy" });
    go("talk", { target_id: "bran" });
    go("move", { to: "mine_entrance" });
    expect(actions()).not.toContain('"grik"');
    go("move", { to: "gallery" });
    go("talk", { target_id: "pik" });
    go("interact", { target_id: "pik", option_id: "take_pik" });
    go("move", { to: "gallery" });
    go("move", { to: "shaft" });
    const end = go("interact", { target_id: "timbers", option_id: "pull_keystone" });
    expect(end.conclusion.title).toBe("置いていかれた子");
  });
});
