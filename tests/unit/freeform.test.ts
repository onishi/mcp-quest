import type { Kernel } from "@mcp-quest/kernel";
import { eldiaWorld } from "@mcp-quest/world";
import { describe, expect, it } from "vitest";
import { makeKernel, newCharacter, newPlayer, rid } from "../helpers/world.js";

function setup(adventure = "goblin_village", cls = "thief", seed?: string) {
  const { kernel, sql } = makeKernel(seed ? { seed: () => seed } : {});
  const acc = newPlayer(kernel);
  const chr = newCharacter(kernel, acc, cls);
  const s = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: adventure, request_id: rid() }) as any;
  let turn = s.turn as number;
  const go = (action_id: string, parameters: Record<string, string> = {}) => {
    const r = kernel.call(acc, "act", { episode_id: s.episode_id, action_id, parameters, expected_turn: turn, request_id: rid() }) as any;
    turn = r.turn;
    return r;
  };
  return { kernel, sql, acc, chr, ep: s.episode_id as string, go };
}

describe("free-form play", () => {
  it("get_actions is GM material: verbs + affordances, no player-facing menu", () => {
    const { kernel, acc, ep, go } = setup();
    go("move", { to: "mine_entrance" });
    const a = kernel.call(acc, "get_actions", { episode_id: ep }) as any;
    expect(a.actions[0].action_id).toBe("attempt");
    expect(a.gm_note).toContain("一覧を見せない");
    const bypass = a.affordances.find((x: any) => x.via === "attempt" && x.target_id === "sentry_post");
    expect(bypass.skills).toEqual(expect.arrayContaining(["stealth", "deception", "acrobatics", "athletics"]));
    // Human decision 2026-12-15: the numbers are shown before a roll, so each skill carries its preview.
    for (const ch of bypass.checks) {
      expect(ch).toMatchObject({ skill: expect.any(String), difficulty: expect.any(Number), modifier: expect.any(Number) });
      expect(ch.success_percent).toBe(Math.max(0, Math.min(20, 21 - ch.difficulty + ch.modifier)) * 5);
      expect(ch.need).toBe(Math.max(1, ch.difficulty - ch.modifier));
    }
    expect(bypass.checks.map((x: any) => x.skill).sort()).toEqual([...bypass.skills].sort());
    expect(Array.isArray(bypass.failure_cost)).toBe(true);
    // the generic attempt states each difficulty's number
    expect(a.actions[0].parameters.difficulty).toContainEqual({ id: "hard", dc: 16, label: "困難" });
  });

  it("says what failing costs in words, without the clock, and previews conversation checks too", () => {
    const { kernel, acc, ep, go } = setup();
    go("move", { to: "mine_entrance" });
    const a = kernel.call(acc, "get_actions", { episode_id: ep }) as any;
    const bypass = a.affordances.find((x: any) => x.via === "attempt" && x.target_id === "sentry_post");
    expect(bypass.failure_cost).toEqual(["状況が悪くなる"]);
    expect(JSON.stringify(a.affordances)).not.toContain("alarm");
    const scare = a.affordances.find((x: any) => x.via === "talk" && x.target_id === "sentry_post" && x.approach === "intimidate");
    expect(scare.checks).toEqual([expect.objectContaining({ skill: "intimidation", difficulty: 11 })]);
    expect(scare.failure_cost).toEqual(["状況が悪くなる"]);
    // investigation stays unannounced (hidden clues)
    expect(a.affordances.some((x: any) => x.via === "investigate")).toBe(false);
  });

  it("the GM is told to announce the numbers and ask before a costly roll", async () => {
    const { GM_INSTRUCTIONS } = await import("@mcp-quest/kernel");
    expect(GM_INSTRUCTIONS).toContain("【判定の予告】");
    expect(GM_INSTRUCTIONS).toContain("挑むか確かめる");
  });

  it("the player can reconsider a costly roll without spending a turn, then roll at the previewed odds", () => {
    const { kernel, acc, chr, ep, go } = setup();
    go("move", { to: "mine_entrance" });
    const scene = kernel.call(acc, "observe", { episode_id: ep }) as any;
    const character = kernel.call(acc, "get_character", { character_id: chr });
    const budget = kernel.call(acc, "get_play_budget", {});
    const a = kernel.call(acc, "get_actions", { episode_id: ep }) as any;
    const bypass = a.affordances.find((x: any) => x.via === "attempt" && x.target_id === "sentry_post");
    expect(bypass.failure_cost).toEqual(["状況が悪くなる"]);
    const again = kernel.call(acc, "get_actions", { episode_id: ep }) as any;
    expect(again).toEqual(a);
    expect(kernel.call(acc, "observe", { episode_id: ep })).toEqual(scene);
    expect(kernel.call(acc, "get_character", { character_id: chr })).toEqual(character);
    expect(kernel.call(acc, "get_play_budget", {})).toEqual(budget);
    const pre = bypass.checks.find((x: any) => x.skill === "stealth");
    const r = go("attempt", { target_id: "sentry_post", skill: "stealth", intent: "見張りの目を盗む" });
    expect(r.turn).toBe(scene.turn + 1);
    expect(r.result.checks).toHaveLength(1);
    expect(r.result.checks[0]).toMatchObject({ difficulty: pre.difficulty, modifier: pre.modifier });
    expect(r.result.checks[0].outcome).toBe(r.result.checks[0].dice >= pre.need ? "success" : "failure");
  });

  it("the same obstacle can be overcome with different skills", () => {
    for (const skill of ["stealth", "deception", "acrobatics", "athletics"]) {
      const { go } = setup();
      go("move", { to: "mine_entrance" });
      const r = go("attempt", { target_id: "sentry_post", skill, intent: "見張りをどうにかする" });
      expect(r.result.checks[0].skill).toBe(skill);
      expect(r.narrative_license.level).toBe("embellish");
    }
  });

  it("social skills on an NPC route to the matching conversation trigger", () => {
    const { go } = setup();
    go("move", { to: "smithy" });
    const r = go("attempt", { target_id: "bran", skill: "persuasion", intent: "鉱山の話を聞かせてほしいと頼む" });
    expect(r.result.checks[0]).toMatchObject({ skill: "persuasion", difficulty: 12 });
  });

  it("anything else is a generic attempt: server rolls, GM narrates freely within limits, no story facts change", () => {
    const { kernel, acc, ep, go } = setup();
    const before = kernel.call(acc, "observe", { episode_id: ep }) as any;
    const r = go("attempt", { target_id: "notice_board", skill: "athletics", intent: "掲示板を逆立ちして眺める", difficulty: "hard" });
    expect(r.improvised.outcome).toMatch(/success|failure/);
    expect(r.result.checks[0].difficulty).toBe(16);
    expect(r.narrative_license.level).toBe("free");
    expect(r.narrative_license.must_not.join()).toContain("手がかり");
    expect(r.known_clues ?? r.revealed_clues).toEqual([]);
    expect(r.scene.node).toBe(before.scene.node);
  });

  it("trivial actions need no roll and do not consume the story budget", () => {
    const { go } = setup();
    let r: any;
    for (let i = 0; i < 30; i++) r = go("attempt", { intent: "エールを一杯頼む" });
    expect(r.result.checks).toHaveLength(0);
    expect(r.progress.story_turn).toBe(0);
    expect(r.progress.episode_complete).toBe(false);
  });

  it("there is still a hard cap so every episode ends", () => {
    const { go } = setup();
    let r: any;
    for (let i = 0; i < 48 && !r?.progress.episode_complete; i++) r = go("attempt", { intent: "ぼんやりする" });
    expect(r.progress.episode_complete).toBe(true);
  });

  it("free conversation returns in-character material from public data only", () => {
    const { go } = setup();
    go("talk", { target_id: "marta" }); // scripted briefing
    go("talk", { target_id: "marta" }); // scripted follow-up
    const r = go("talk", { target_id: "marta", topic: "昔の冒険の話" });
    expect(r.npc_reaction.manner).toBeDefined();
    expect(r.narrative_license.level).toBe("free");
    const marta = eldiaWorld.npcs.find((n) => n.id === "npc_marta")!;
    expect(marta.rumors).toContain(r.npc_reaction.may_mention);
  });

  it("improvised moves work in combat", () => {
    const { go } = setup("goblin_village", "warrior", "combat-seed");
    go("move", { to: "mine_entrance" });
    go("interact", { target_id: "sentry_post", option_id: "attack_sentry" });
    const r = go("attempt", { target_id: "sentry", skill: "athletics", intent: "盾で殴りつける" });
    expect(r.result.combat[0].kind).toBe("player_attack");
  });

  it("when the player is stuck, the GM receives a subtle nudge (not a menu)", () => {
    const { go } = setup();
    go("move", { to: "mine_entrance" });
    go("attempt", { intent: "空を見上げる" });
    const r = go("attempt", { intent: "あくびをする" });
    expect(r.gm_nudge.text).toContain("見張り");
    expect(r.gm_nudge.how).toContain("選択肢として列挙しない");
  });
});
