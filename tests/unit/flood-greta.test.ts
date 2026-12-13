import { describe, expect, it } from "vitest";
import { eldiaWorld } from "@mcp-quest/world";
import { makeKernel, newPlayer, rid } from "../helpers/world.js";

const fact = (id: string) => eldiaWorld.facts.find((f) => f.id === id)!;
const establish = (kernel: any, id: string, at: string) =>
  kernel.sql.run("INSERT OR REPLACE INTO facts (id, text, status, visibility, source_event_ids, established_at) VALUES (?, ?, 'established', 'public', '[]', ?)", id, fact(id).text, at);

function setup(extraFacts: string[] = [], seed = "s0") {
  let now = new Date("2026-12-10T03:00:00Z");
  const { kernel } = makeKernel({ now: () => now, seed: () => seed });
  for (const id of ["fact_weide_road_open", "fact_weide_ferry_kept", ...extraFacts]) establish(kernel, id, "2026-12-09T03:00:00.000Z");
  const acc = newPlayer(kernel);
  const chr = (kernel.call(acc, "create_character", { name: "テスト", race: "human", class: "warrior", request_id: rid() }) as any).character.character_id;
  return { kernel, acc, chr, setNow: (d: Date) => (now = d) };
}

function play(kernel: any, acc: string, chr: string, adventure: string) {
  const s = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: adventure, request_id: rid() }) as any;
  let turn = s.turn as number;
  return (action_id: string, parameters: Record<string, string> = {}) => {
    const r = kernel.call(acc, "act", { episode_id: s.episode_id, action_id, parameters, expected_turn: turn, request_id: rid() }) as any;
    turn = r.turn;
    return r;
  };
}

/** Cross with Greta, ferry the people back, then keep failing to free the horses until the sandbar sinks. */
function tryToLoseTheRiver(go: ReturnType<typeof play>) {
  go("move", { to: "bank" });
  go("talk", { target_id: "greta" });
  go("interact", { target_id: "boat", option_id: "cross_with_greta" });
  go("move", { to: "sandbar" });
  let r = go("interact", { target_id: "passengers", option_id: "ferry_people" });
  for (let i = 0; i < 6 && !r.progress.episode_complete; i++) {
    r = go("attempt", { target_id: "horses", intent: "水の下の留め具を外す", skill: "athletics" });
    if (r.result?.checks?.[0]?.success) return undefined; // the horses got free: not this seed
  }
  return r.progress.episode_complete ? r : undefined;
}

/** The first seed (in a fixed order) whose dice sink the sandbar. */
function loseTheRiver(extraFacts: string[] = []) {
  for (let i = 0; i < 300; i++) {
    const w = setup(extraFacts, `seed-${i}`);
    const end = tryToLoseTheRiver(play(w.kernel, w.acc, w.chr, "weide_flood"));
    if (end) return { ...w, end };
  }
  throw new Error("no seed sank the sandbar");
}

describe("the flood night can take Greta (phase 4, 4-4)", () => {
  it("if the sandbar sinks while Greta is out on her boat, she goes missing, and the next morning the ferry's successor opens", () => {
    const { kernel, end, setNow } = loseTheRiver();
    expect(end.progress.episode_complete).toBe(true);
    expect(end.conclusion.title).toBe("戻らない舟");
    expect(end.conclusion.world_changes).toContain(fact("fact_weide_flood_greta_lost").text);
    expect(kernel.sql.all<any>("SELECT status FROM entities WHERE id = 'npc_greta'")[0].status).toBe("missing");
    // Greta's other adventures close for everyone (their dependency is lost).
    const other = newPlayer(kernel);
    const chr2 = (kernel.call(other, "create_character", { name: "別人", race: "elf", class: "mage", request_id: rid() }) as any).character.character_id;
    const list = (kernel.call(other, "get_adventures", { character_id: chr2 }) as any).adventures as any[];
    expect(list.find((a) => a.adventure_id === "weide_flood").available).toBe(false);
    expect(list.find((a) => a.adventure_id === "weide_ferry_successor").available).toBe(false); // not the same day
    // Next morning: the ferry role is vacant, its fact becomes canon, the successor adventure opens.
    setNow(new Date("2026-12-10T19:30:00Z"));
    const c = kernel.dailyConsequence("2026-12-10") as any;
    expect(c.new_vacancies.map((v: any) => [v.role_id, v.lost[0].status])).toEqual([["role_weide_ferry", "missing"]]);
    expect(c.established_facts).toEqual(["fact_weide_ferry_vacant"]);
    const after = (kernel.call(other, "get_adventures", { character_id: chr2 }) as any).adventures as any[];
    expect(after.find((a) => a.adventure_id === "weide_ferry_successor").available).toBe(true);
  });

  it("in a world whose flood night is already canon, the sinking sandbar does not take Greta", () => {
    const { kernel, end } = loseTheRiver(["fact_weide_flood_all_saved"]);
    expect(end.conclusion.title).toBe("沈んだ中洲");
    expect(kernel.sql.all<any>("SELECT status FROM entities WHERE id = 'npc_greta'")[0].status).toBe("alive");
  });
});
