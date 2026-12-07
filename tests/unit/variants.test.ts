import { describe, expect, it } from "vitest";
import { factDefinitionErrors, type Kernel } from "@mcp-quest/kernel";
import { eldiaWorld } from "@mcp-quest/world";
import { locationVariants, npcVariants } from "../../world/initial/riefen-variants.js";
import { makeKernel, newCharacter, newPlayer, rid } from "../helpers/world.js";

let clock = 0;
/** Store a fact with its real text; each call is a little later than the last. */
function setFact(kernel: Kernel, id: string, status = "established", supersededBy: string | null = null) {
  const def = eldiaWorld.facts.find((f) => f.id === id)!;
  kernel.sql.run(
    "INSERT OR REPLACE INTO facts (id, text, status, visibility, established_at, superseded_by) VALUES (?, ?, ?, ?, ?, ?)",
    id,
    def.text,
    status,
    def.visibility,
    `2026-12-01T00:00:${String(clock++ % 60).padStart(2, "0")}Z`,
    supersededBy,
  );
}

function play(kernel: Kernel, adventure: string) {
  const acc = newPlayer(kernel);
  const chr = newCharacter(kernel, acc);
  const s = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: adventure, request_id: rid() }) as any;
  let turn = s.turn as number;
  return {
    acc,
    chr,
    s,
    go(action_id: string, parameters: Record<string, string> = {}) {
      const r = kernel.call(acc, "act", { episode_id: s.episode_id, action_id, parameters, expected_turn: turn, request_id: rid() }) as any;
      turn = r.turn;
      return r;
    },
    inspect: (target_id: string) => kernel.call(acc, "inspect", { episode_id: s.episode_id, target_id }) as any,
  };
}

describe("NPC and location variants", () => {
  it("show what changed in the village, but not inside the scenario that settles the same question", () => {
    const { kernel } = makeKernel();
    setFact(kernel, "fact_gord_seeks_friend");
    setFact(kernel, "fact_spirit_promise_delivered");
    setFact(kernel, "fact_harold_coin_returned");
    setFact(kernel, "fact_chapel_bell_rings");
    const p = play(kernel, "gord_trail");

    // last_drink's ending shows in the tavern; gord_trail's own ending (coin returned) does not
    expect(p.s.scene.location_changes).toEqual(["隅の席の酒が、朝になって消えていることはもうない。"]);
    const gord = p.inspect("gord");
    expect(gord.public_profile).toBe(eldiaWorld.npcs.find((n) => n.id === "npc_gord")!.publicProfile);

    // Hilda gossips about what changed (every other line), alongside her usual rumours
    p.go("move", { to: "inn" });
    p.go("talk", { target_id: "hilda" }); // scripted
    const mentions = [p.go("talk", { target_id: "hilda" }), p.go("talk", { target_id: "hilda" })].map((r) => r.npc_reaction?.may_mention);
    expect(mentions.join("")).toContain("もう誰が座ってもいい");
    expect(mentions.join("")).not.toContain("銀貨を丘の遺跡に返し"); // gord_trail's own question stays open
  });

  it("does not apply variants for the question the current scenario can settle", () => {
    const { kernel } = makeKernel();
    setFact(kernel, "fact_chapel_bell_rings");
    setFact(kernel, "fact_alan_bran_reconciled");
    const p = play(kernel, "silent_bell");
    expect(p.s.scene.location_changes).toBeUndefined();
    expect(p.inspect("alan").public_profile).toBe(eldiaWorld.npcs.find((n) => n.id === "npc_father_alan")!.publicProfile);
  });

  it("are fixed when the adventure starts", () => {
    const { kernel } = makeKernel();
    setFact(kernel, "fact_gord_seeks_friend");
    const p = play(kernel, "gord_trail");
    setFact(kernel, "fact_spirit_promise_delivered");
    const view = kernel.call(p.acc, "observe", { episode_id: p.s.episode_id }) as any;
    expect(view.scene.location_changes).toBeUndefined();
  });
});

describe("world_news", () => {
  it("lists changes made by play, newest first, with what they replaced, and not the initial setting", () => {
    const { kernel } = makeKernel();
    const acc = newPlayer(kernel);
    const chr = newCharacter(kernel, acc);
    const before = (kernel.call(acc, "resume_game", { character_id: chr }) as any).world_news as string[];
    expect(before).toEqual([]);

    setFact(kernel, "fact_highway_bandits", "superseded", "fact_highway_bandits_driven");
    setFact(kernel, "fact_highway_bandits_driven");
    setFact(kernel, "fact_chapel_bell_rings");
    setFact(kernel, "fact_belfry_owls", "personal", "fact_chapel_bell_rings");
    const news = (kernel.call(acc, "resume_game", { character_id: chr }) as any).world_news as string[];
    expect(news).toEqual([
      "光の教会の鐘が、十年ぶりに鳴った。",
      "街道で行商人を脅していた盗賊の一味が追い払われた。（以前は「街道には、行商人から金を巻き上げる盗賊の一味がいる。」）",
    ]);
  });
});

describe("variant definitions", () => {
  it("refer to existing NPCs/locations and public facts only", () => {
    const owners = new Set([...eldiaWorld.npcs.map((n) => n.id), ...eldiaWorld.locations.map((l) => l.id)]);
    for (const id of [...Object.keys(npcVariants), ...Object.keys(locationVariants)]) expect(owners.has(id), id).toBe(true);
    expect(factDefinitionErrors(eldiaWorld)).toEqual([]);

    const bad = {
      ...eldiaWorld,
      npcs: eldiaWorld.npcs.map((n) =>
        n.id === "npc_gord" ? { ...n, variants: [{ when: "fact_spirit_promise", rumors: ["x"] }, { when: "fact_nope", rumors: ["y"] }] } : n,
      ),
    };
    const errors = factDefinitionErrors(bad).join("\n");
    expect(errors).toContain("npc_gord: variant for secret fact fact_spirit_promise");
    expect(errors).toContain("npc_gord: variant for unknown fact fact_nope");
  });
});
