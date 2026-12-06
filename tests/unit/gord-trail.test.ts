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
  return {
    acc,
    chr,
    start() {
      const s = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: "gord_trail", request_id: rid() }) as any;
      let turn = s.turn as number;
      const go = (action_id: string, parameters: Record<string, string> = {}) => {
        const r = kernel.call(acc, "act", { episode_id: s.episode_id, action_id, parameters, expected_turn: turn, request_id: rid() }) as any;
        turn = r.turn;
        return r;
      };
      return { start: s, go };
    },
  };
}

describe("gord_trail (sequel opened by fact_gord_seeks_friend)", () => {
  it("cannot start until someone has set Gord on his friend's trail", () => {
    const { kernel } = makeKernel();
    const p = session(kernel);
    const list = (kernel.call(p.acc, "get_adventures", { character_id: p.chr }) as any).adventures as any[];
    expect(list.find((a) => a.adventure_id === "gord_trail")?.available).toBe(false);
    expect(() => p.start()).toThrow(/前提となる出来事/);
  });

  it("the journal path ends with the coin returned and establishes the fact", () => {
    const { kernel } = makeKernel();
    establish(kernel, "fact_gord_seeks_friend");
    const { go } = session(kernel).start();
    go("talk", { target_id: "gord" });
    go("move", { to: "inn" });
    go("talk", { target_id: "hilda" });
    go("investigate", { target_id: "trunk" });
    go("move", { to: "forest" });
    // Gord is frozen at the place he fled from; the way on is closed until he moves
    expect(() => go("move", { to: "ruins" })).toThrow(/動けずにいる/);
    go("interact", { target_id: "gord", option_id: "show_journal" });
    go("move", { to: "ruins" });
    go("investigate", { target_id: "niches" });
    const end = go("interact", { target_id: "gord", option_id: "return_coin" });
    expect(end.conclusion.title).toBe("渡し賃");
    expect(end.conclusion.world_changes).toContain("酒場の主人ゴルドは、友ハロルドが三十年前に持ち出した銀貨を、丘の上の遺跡の壁龕に返した。");
  });

  it("a later player who keeps the coin gets personal history, not a second canon", () => {
    const { kernel } = makeKernel();
    establish(kernel, "fact_gord_seeks_friend");
    establish(kernel, "fact_harold_coin_returned");
    const { go } = session(kernel).start();
    go("move", { to: "inn" });
    go("talk", { target_id: "hilda" });
    go("investigate", { target_id: "trunk" });
    go("move", { to: "forest" });
    go("interact", { target_id: "gord", option_id: "show_journal" });
    go("move", { to: "ruins" });
    go("investigate", { target_id: "niches" });
    const end = go("interact", { target_id: "gord", option_id: "keep_coin" });
    expect(end.conclusion.title).toBe("ここまで来た");
    expect(end.conclusion.world_changes).toEqual([]);
    const row = kernel.consoleSnapshot().facts.find((f) => f.id === "fact_gord_keeps_coin");
    expect(row?.status).toBe("personal");
  });

  it("branches on the canon of last_drink and on what the character knows", () => {
    const { kernel } = makeKernel();
    establish(kernel, "fact_gord_seeks_friend");
    establish(kernel, "fact_spirit_promise_delivered");
    const p = session(kernel);
    kernel.sql.run(
      "INSERT OR REPLACE INTO facts (id, text, status, visibility, established_at) VALUES ('fact_old_coin_crest', 'x', 'established', 'secret', '2026-12-01T00:00:00Z')",
    );
    kernel.sql.run("INSERT INTO knowledge (character_id, fact_id, learned_event_id) VALUES (?, 'fact_old_coin_crest', 'ev_test')", p.chr);
    const { start, go } = p.start();
    go("move", { to: "forest" });
    // the message was delivered in this world: Gord walks on by himself
    const peace = go("talk", { target_id: "gord" });
    expect(JSON.stringify(peace)).toContain("今度は逃げない");
    go("move", { to: "ruins" });
    // the character saw the crest in last_drink and recognises it at once
    const door = go("investigate", { target_id: "inner_door" });
    expect(JSON.stringify(door)).toContain("見た瞬間に分かった");
    go("investigate", { target_id: "niches" });
    // without the journal or Wen's story, keeping the coin is the choice on offer
    const actions = kernel.call(p.acc, "get_actions", { episode_id: start.episode_id }) as any;
    const options = JSON.stringify(actions);
    expect(options).toContain("keep_coin");
    expect(options).not.toContain("return_coin");
  });
});
