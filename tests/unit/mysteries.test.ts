import { describe, expect, it } from "vitest";
import type { Kernel } from "@mcp-quest/kernel";
import { eldiaWorld } from "@mcp-quest/world";
import { factReachability } from "../../scripts/fact-reachability.js";
import { compiled, makeKernel, newCharacter, newPlayer, rid } from "../helpers/world.js";

// phase 5, 5-2: open questions of the encyclopedia are settled by adventure endings.

const fact = (id: string) => eldiaWorld.facts.find((f) => f.id === id)!;
const status = (kernel: Kernel, id: string) => kernel.sql.all<{ status: string }>("SELECT status FROM facts WHERE id = ?", id)[0]?.status;
const lore = (kernel: Kernel, id: string) => (kernel.publicLore().entries as any[]).find((e) => e.id === id);

function start(kernel: Kernel, adventure: string, cls = "mage") {
  const acc = newPlayer(kernel);
  const chr = newCharacter(kernel, acc, cls);
  const s = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: adventure, request_id: rid() }) as any;
  let turn = s.turn as number;
  const go = (action_id: string, parameters: Record<string, string> = {}) => {
    const r = kernel.call(acc, "act", { episode_id: s.episode_id, action_id, parameters, expected_turn: turn, request_id: rid() }) as any;
    turn = r.turn;
    return r;
  };
  /** Stand-in for successful dice checks (the checks are covered by the random simulation). */
  const grant = (flags: string[], clues: string[]) => {
    const row = kernel.sql.all<{ state: string }>("SELECT state FROM episodes WHERE episode_id = ?", s.episode_id)[0]!;
    const st = JSON.parse(row.state);
    st.flags.push(...flags);
    st.clues.push(...clues);
    kernel.sql.run("UPDATE episodes SET state = ? WHERE episode_id = ?", JSON.stringify(st), s.episode_id);
  };
  return { go, grant };
}

/** The glowing well solved without dice: chapel records (the sleep-sealing stone), the watchman, the prayer. */
function restoreWithPrayer(go: (a: string, p?: Record<string, string>) => any) {
  go("move", { to: "chapel" });
  go("talk", { target_id: "alan" });
  go("investigate", { target_id: "records" });
  go("move", { to: "square_night" });
  go("talk", { target_id: "rolf_night" });
  go("move", { to: "well_bottom" });
  return go("use_item", { item_id: "seal_prayer", target_id: "seal_stone" });
}

describe("mysteries settled by play (phase 5, 5-2)", () => {
  it("every answer of an open question can be reached by some adventure ending", () => {
    const r = factReachability(eldiaWorld, compiled.scenarios);
    for (const e of eldiaWorld.lore!) for (const a of e.answers ?? []) expect(r.reachableFacts.has(a), `${e.id}: ${a}`).toBe(true);
  });

  it("restoring the seal after reading the chapel records answers what the light was, the morning after", () => {
    let now = new Date("2026-12-10T03:00:00Z");
    const { kernel } = makeKernel({ now: () => now });
    expect(lore(kernel, "lore_riefen_well_light").status).toBe("unsolved");
    const end = restoreWithPrayer(start(kernel, "glowing_well").go);
    expect(end.conclusion.title).toBe("結び直された封印");
    expect(end.conclusion.world_changes).toContain(fact("fact_well_light_sleep_seal").text);
    expect(status(kernel, "fact_well_light_sleep_seal")).toBe("established");
    now = new Date("2026-12-10T19:30:00Z");
    kernel.dailyReport("2026-12-10");
    expect(lore(kernel, "lore_riefen_well_light")).toMatchObject({ status: "settled", answer: fact("fact_well_light_sleep_seal").text });
    expect(lore(kernel, "lore_riefen_well")).toMatchObject({ status: "settled", answer: fact("fact_well_restored").text });
  });

  it("two adventurers solving the same mystery at once: the first ending is canon, the second is personal history", () => {
    let now = new Date("2026-12-10T03:00:00Z");
    const { kernel } = makeKernel({ now: () => now });
    const a = start(kernel, "glowing_well");
    const b = start(kernel, "glowing_well", "warrior"); // both started before either finished
    restoreWithPrayer(a.go);
    // b lifts the stone after reading its crest
    b.go("move", { to: "chapel" });
    b.grant(["stone_removed"], ["c_seal_crest"]);
    const end = b.go("talk", { target_id: "alan" });
    expect(end.conclusion.title).toBe("教会の封印石");
    expect(status(kernel, "fact_well_light_sleep_seal")).toBe("established");
    expect(status(kernel, "fact_well_light_crest")).toBe("personal");
    expect(status(kernel, "fact_seal_in_chapel")).toBe("personal");
    now = new Date("2026-12-10T19:30:00Z");
    kernel.dailyReport("2026-12-10");
    const text = JSON.stringify(kernel.publicLore());
    expect(text).toContain(fact("fact_well_light_sleep_seal").text);
    expect(text).not.toContain(fact("fact_well_light_crest").text);
  });

  it("an ending without the telling clue leaves the question open", () => {
    let now = new Date("2026-12-10T03:00:00Z");
    const { kernel } = makeKernel({ now: () => now });
    const b = start(kernel, "glowing_well", "warrior");
    b.go("move", { to: "chapel" });
    b.grant(["stone_removed"], []);
    expect(b.go("talk", { target_id: "alan" }).conclusion.title).toBe("教会の封印石");
    now = new Date("2026-12-10T19:30:00Z");
    kernel.dailyReport("2026-12-10");
    expect(lore(kernel, "lore_riefen_well_light").status).toBe("unsolved");
    expect(lore(kernel, "lore_riefen_well").status).toBe("settled");
  });

  it("resealing the ruins door after learning of the graves answers the ruins' origin (the tablet stays private)", () => {
    let now = new Date("2026-12-10T03:00:00Z");
    const { kernel } = makeKernel({ now: () => now });
    kernel.sql.run("INSERT INTO facts (id, text, status, visibility, established_at) VALUES ('fact_seal_in_chapel', 'x', 'established', 'public', '2026-12-01T00:00:00Z')");
    const p = start(kernel, "ruins_door");
    p.go("talk", { target_id: "wen" });
    p.grant(["resealed"], ["c_grave", "c_tablet"]);
    const end = p.go("talk", { target_id: "wen" });
    expect(end.conclusion.title).toBe("子守唄");
    expect(status(kernel, "fact_ruins_origin_graves")).toBe("established");
    expect(status(kernel, "fact_ruins_origin_lullaby")).toBeUndefined();
    now = new Date("2026-12-10T19:30:00Z");
    kernel.dailyReport("2026-12-10");
    expect(lore(kernel, "lore_riefen_ruins_origin")).toMatchObject({ status: "settled", answer: fact("fact_ruins_origin_graves").text });
  });
});
