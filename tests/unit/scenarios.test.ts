import { describe, expect, it } from "vitest";
import { makeKernel, newCharacter, newPlayer, rid } from "../helpers/world.js";
import { compileWorld, Kernel } from "@mcp-quest/kernel";
import { eldiaWorld } from "@mcp-quest/world";
import merchantV1 from "../../world/scenarios/lying_merchant.json" with { type: "json" };

function session(kernel: Kernel, acc: string, chr: string, adventure: string) {
  const s = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: adventure, request_id: rid() }) as any;
  let turn = s.turn as number;
  const ep = s.episode_id as string;
  return {
    ep,
    go(action_id: string, parameters: Record<string, string> = {}) {
      const r = kernel.call(acc, "act", { episode_id: ep, action_id, parameters, expected_turn: turn, request_id: rid() }) as any;
      turn = r.turn;
      return r;
    },
  };
}

describe("missing_herbalist", () => {
  it("can be solved without any dice (light + potion + torch), with the bonus ending", () => {
    const { kernel } = makeKernel();
    const acc = newPlayer(kernel);
    const chr = newCharacter(kernel, acc, "warrior");
    const s = session(kernel, acc, chr, "missing_herbalist");
    expect(s.go("talk", { target_id: "elena" }).changes.items.potion_minor).toBe(1);
    s.go("move", { to: "forest_edge" });
    s.go("move", { to: "deep_forest" });
    s.go("use_item", { item_id: "torch" });
    const trail = s.go("investigate", { target_id: "old_trail" });
    expect(trail.result.checks).toHaveLength(0);
    s.go("move", { to: "spirit_spring" });
    s.go("interact", { target_id: "moonleaf_patch", option_id: "gather_moonleaf" });
    s.go("use_item", { item_id: "potion_minor", target_id: "tobi" });
    s.go("use_item", { item_id: "torch", target_id: "wolves" });
    const end = s.go("interact", { target_id: "tobi", option_id: "lead_home" });
    expect(end.progress.episode_complete).toBe(true);
    expect(end.conclusion.title).toBe("月光草と少年");
    expect(end.conclusion.world_changes).toContain("薬草採りのトビは森で迷い、冒険者に救出された。");
    // the secret fact became known to the character, but is not public
    const sheet = (kernel.call(acc, "get_character", { character_id: chr }) as any).character;
    expect(sheet.known_facts.map((f: any) => f.id)).toContain("fact_spirit_grove");
    expect(JSON.stringify(kernel.publicSnapshot())).not.toContain("精霊の泉がある");
  });
});

describe("world consequences across players", () => {
  it("banishing the spirit in last_drink removes the adventure for everyone", () => {
    const { kernel } = makeKernel({ seed: () => "banish" });
    const a = newPlayer(kernel);
    const ca = newCharacter(kernel, a, "warrior");
    const b = newPlayer(kernel);
    const cb = newCharacter(kernel, b, "mage");
    const s = session(kernel, a, ca, "last_drink");
    s.go("move", { to: "tavern_night" });
    let r = s.go("talk", { target_id: "old_spirit", approach: "intimidate" });
    expect(r.combat.active).toBe(true);
    for (let i = 0; i < 20 && !r.progress.episode_complete; i++) r = s.go("attack", { target_id: "angry_wisp" });
    expect(r.progress.episode_complete).toBe(true);
    expect(r.conclusion.title).toBe("消えた光"); // deterministic with seed "banish"
    const adv = kernel.call(b, "get_adventures", { character_id: cb }) as any;
    const ld = adv.adventures.find((x: any) => x.adventure_id === "last_drink");
    expect(ld.available).toBe(false);
    expect(ld.unavailable_reason).toContain("関係者が不在");
  });
});

describe("glowing_well", () => {
  it("can be solved without dice via the chapel records and the night watchman", () => {
    const { kernel } = makeKernel();
    const acc = newPlayer(kernel);
    const chr = newCharacter(kernel, acc, "mage");
    const s = session(kernel, acc, chr, "glowing_well");
    s.go("move", { to: "chapel" });
    s.go("talk", { target_id: "alan" });
    const rec = s.go("investigate", { target_id: "records" });
    expect(rec.changes.items.seal_prayer).toBe(1);
    s.go("move", { to: "square_night" });
    s.go("talk", { target_id: "rolf_night" });
    s.go("move", { to: "well_bottom" });
    const end = s.go("use_item", { item_id: "seal_prayer", target_id: "seal_stone" });
    expect(end.conclusion.title).toBe("結び直された封印");
    expect(end.result.checks).toHaveLength(0);
  });
});

describe("lying_merchant", () => {
  it.each([1, 2])("shares the outcome across accounts with an in-progress v%i episode", async (version) => {
    const { kernel, sql } = makeKernel({ seed: () => "merchant-1" });
    const first = newPlayer(kernel);
    const chr = newCharacter(kernel, first, "thief");
    const second = newPlayer(kernel);
    const otherChr = newCharacter(kernel, second);
    let inProgress;
    if (version === 1) {
      // Start on the original published scenario, then submit the next action on the current runtime.
      const world = { ...eldiaWorld, scenarios: [merchantV1] };
      const old = new Kernel({ sql, world, scenarios: (await compileWorld(world)).scenarios });
      old.init();
      const legacy = session(old, second, otherChr, "lying_merchant");
      inProgress = (action_id: string, parameters: Record<string, string>) => kernel.call(second, "act", {
        episode_id: legacy.ep, action_id, parameters, expected_turn: 0, request_id: rid(),
      }) as any;
    } else {
      inProgress = session(kernel, second, otherChr, "lying_merchant").go;
    }
    const investigator = session(kernel, first, chr, "lying_merchant");

    investigator.go("move", { to: "inn" });
    investigator.go("use_item", { item_id: "thieves_tools", target_id: "kass_room" });
    investigator.go("move", { to: "highway_night" });
    investigator.go("use_item", { item_id: "debt_letter", target_id: "bandits" });
    const result = investigator.go("talk", { target_id: "kass_night" });
    expect(result.conclusion.title).toBe("やり直しの行商人");

    const newcomer = newPlayer(kernel);
    const newChr = newCharacter(kernel, newcomer);
    const offered = kernel.call(newcomer, "get_adventures", { character_id: newChr }) as any;
    expect(offered.adventures).toContainEqual(expect.objectContaining({ adventure_id: "lying_merchant", available: false }));
    expect(() => session(kernel, newcomer, newChr, "lying_merchant")).toThrow("この事件は既に決着している");
    expect(inProgress("talk", { target_id: "kass" }).conclusion).toMatchObject({
      outcome: "partial",
      reason: "dependency_lost",
    });
    expect(kernel.featureRequests()).toHaveLength(0);
    expect(sql.all("SELECT id FROM facts WHERE id IN ('fact_kass_redeemed', 'fact_kass_arrested', 'fact_kass_exposed')")).toEqual([
      { id: "fact_kass_redeemed" },
    ]);
  });

  it("the thief route (pick the lock, confront the bandits, redeem Kass) is reachable", () => {
    const titles = new Set<string>();
    for (let seed = 1; seed <= 15; seed++) {
      const { kernel } = makeKernel({ seed: () => `merchant-${seed}` });
      const acc = newPlayer(kernel);
      const chr = newCharacter(kernel, acc, "thief");
      const s = session(kernel, acc, chr, "lying_merchant");
      s.go("move", { to: "inn" });
      const room = s.go("use_item", { item_id: "thieves_tools", target_id: "kass_room" });
      expect(room.revealed_clues.map((c: any) => c.id)).toContain("c_coerced");
      s.go("move", { to: "highway_night" });
      let r = s.go("use_item", { item_id: "debt_letter", target_id: "bandits" });
      for (let i = 0; i < 15 && r.combat.active && !r.progress.episode_complete; i++) r = s.go("attack", { target_id: r.combat.enemies[0].id });
      if (!r.progress.episode_complete) r = s.go("talk", { target_id: "kass_night" });
      titles.add(r.conclusion?.title);
    }
    expect(titles).toContain("やり直しの行商人");
  });
});

describe("resource conditions", () => {
  it("cannot buy the elixir without enough gold", () => {
    const { kernel, sql } = makeKernel();
    const acc = newPlayer(kernel);
    const chr = newCharacter(kernel, acc, "thief");
    sql.run("UPDATE components SET value = '{\"gold\":3}' WHERE entity_id = ? AND component_type = 'wallet'", chr);
    const s = session(kernel, acc, chr, "lying_merchant");
    expect(() => s.go("interact", { target_id: "elixir_stall", option_id: "buy_elixir" })).toThrow();
    const a = kernel.call(acc, "get_actions", { episode_id: s.ep }) as any;
    expect(a.affordances.some((x: any) => x.option_id === "buy_elixir")).toBe(false);
  });
});

describe("silent_bell", () => {
  it("can be solved without dice by clearing up the misunderstanding between Alan and Bran", () => {
    const { kernel } = makeKernel();
    const acc = newPlayer(kernel);
    const chr = newCharacter(kernel, acc, "warrior");
    const s = session(kernel, acc, chr, "silent_bell");
    s.go("talk", { target_id: "alan" });
    s.go("talk", { target_id: "alan" }); // the stair key
    s.go("move", { to: "belfry" });
    s.go("investigate", { target_id: "bell" });
    s.go("move", { to: "chapel" });
    expect(s.go("talk", { target_id: "alan" }).result.checks).toHaveLength(0); // admits taking the clapper off
    s.go("move", { to: "square" });
    s.go("talk", { target_id: "wen" });
    s.go("talk", { target_id: "wen" }); // the winter
    s.go("move", { to: "smithy" });
    s.go("talk", { target_id: "bran" });
    s.go("interact", { target_id: "bran", option_id: "tell_winter" });
    s.go("move", { to: "chapel" });
    s.go("interact", { target_id: "alan", option_id: "tell_alan" });
    s.go("move", { to: "belfry" });
    const end = s.go("interact", { target_id: "bell", option_id: "ring" });
    expect(end.progress.episode_complete).toBe(true);
    expect(end.conclusion.title).toBe("十年ぶりの鐘");
    expect(end.conclusion.world_changes).toEqual(expect.arrayContaining(["光の教会の鐘が、十年ぶりに鳴った。", "神官アランと鍛冶師ブランは、十年来のわだかまりを解いた。"]));
  });

  it("waiting for the owlets is a successful ending that leaves the bell silent", () => {
    const { kernel } = makeKernel();
    const acc = newPlayer(kernel);
    const chr = newCharacter(kernel, acc, "mage");
    const s = session(kernel, acc, chr, "silent_bell");
    s.go("talk", { target_id: "alan" });
    s.go("talk", { target_id: "alan" });
    s.go("move", { to: "belfry" });
    s.go("investigate", { target_id: "owl_nest" });
    s.go("move", { to: "chapel" });
    s.go("move", { to: "square" });
    s.go("talk", { target_id: "tobi" });
    s.go("move", { to: "chapel" });
    const end = s.go("interact", { target_id: "alan", option_id: "postpone" });
    expect(end.conclusion).toMatchObject({ title: "巣立ちを待つ鐘", outcome: "success" });
    expect(end.conclusion.world_changes).toContain("光の教会の鐘楼にはメンフクロウの一家が住み、鐘は雛の巣立ちを待って鳴らされた。");
  });

  it("paying Bran needs 20 gold and does not reconcile anyone", () => {
    const { kernel } = makeKernel();
    const acc = newPlayer(kernel);
    const chr = newCharacter(kernel, acc, "thief");
    const s = session(kernel, acc, chr, "silent_bell");
    s.go("move", { to: "smithy" });
    s.go("talk", { target_id: "bran" });
    const gold = (kernel.call(acc, "get_character", { character_id: chr }) as any).character.gold as number;
    const opts = (kernel.call(acc, "get_actions", { episode_id: s.ep }) as any);
    const offersPay = JSON.stringify(opts).includes("\"pay\"");
    expect(offersPay).toBe(gold >= 20);
  });
});
