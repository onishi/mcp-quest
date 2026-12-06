import { describe, expect, it } from "vitest";
import type { Kernel } from "@mcp-quest/kernel";
import { makeKernel, newCharacter, newPlayer, rid } from "../helpers/world.js";

const establish = (kernel: Kernel, id: string) =>
  kernel.sql.run(
    "INSERT OR REPLACE INTO facts (id, text, status, visibility, established_at) VALUES (?, 'x', 'established', 'public', '2026-12-01T00:00:00Z')",
    id,
  );

/** Stand-in for a successful dice check: the checks themselves are covered by the random simulation. */
function setFlag(kernel: Kernel, episodeId: string, flag: string) {
  const row = kernel.sql.all<{ state: string }>("SELECT state FROM episodes WHERE episode_id = ?", episodeId)[0]!;
  const st = JSON.parse(row.state);
  st.flags.push(flag);
  kernel.sql.run("UPDATE episodes SET state = ? WHERE episode_id = ?", JSON.stringify(st), episodeId);
}

function session(kernel: Kernel, adventure: string) {
  const acc = newPlayer(kernel);
  const chr = newCharacter(kernel, acc);
  return {
    acc,
    chr,
    available: () =>
      ((kernel.call(acc, "get_adventures", { character_id: chr }) as any).adventures as any[]).find((a) => a.adventure_id === adventure)?.available,
    knows: (fact: string) => kernel.sql.all("SELECT 1 FROM knowledge WHERE character_id = ? AND fact_id = ?", chr, fact).length === 1,
    start() {
      const s = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: adventure, request_id: rid() }) as any;
      let turn = s.turn as number;
      const go = (action_id: string, parameters: Record<string, string> = {}) => {
        const r = kernel.call(acc, "act", { episode_id: s.episode_id, action_id, parameters, expected_turn: turn, request_id: rid() }) as any;
        turn = r.turn;
        return r;
      };
      const actions = () => JSON.stringify(kernel.call(acc, "get_actions", { episode_id: s.episode_id }));
      return { ep: s.episode_id as string, go, actions };
    },
  };
}

const factStatus = (kernel: Kernel, id: string) => kernel.consoleSnapshot().facts.find((f) => f.id === id)?.status;

describe("elena_forbidden (entry)", () => {
  function toConfession(kernel: Kernel) {
    const p = session(kernel, "elena_forbidden");
    const g = p.start();
    g.go("talk", { target_id: "alan" });
    g.go("move", { to: "apothecary" });
    g.go("talk", { target_id: "lila" });
    expect(() => g.go("move", { to: "back_room" })).toThrow(/鍵がかかっている/);
    setFlag(kernel, g.ep, "door_open");
    g.go("move", { to: "back_room" });
    g.go("investigate", { target_id: "notes" });
    g.go("talk", { target_id: "elena" });
    return { p, ...g };
  }

  it("helping with the ritual settles fact_elena_gave_years and teaches the secret", () => {
    const { kernel } = makeKernel();
    const { p, go } = toConfession(kernel);
    expect(p.knows("fact_elena_forbidden_research")).toBe(true);
    const end = go("interact", { target_id: "elena", option_id: "help_ritual" });
    expect(end.conclusion.title).toBe("白い髪");
    expect(factStatus(kernel, "fact_elena_gave_years")).toBe("established");
  });

  it("reporting to Alan settles fact_elena_under_watch", () => {
    const { kernel } = makeKernel();
    const { go } = toConfession(kernel);
    go("move", { to: "apothecary" });
    go("move", { to: "chapel" });
    const end = go("interact", { target_id: "alan", option_id: "report" });
    expect(end.conclusion.title).toBe("封じられた扉");
    expect(factStatus(kernel, "fact_elena_under_watch")).toBe("established");
  });

  it("turning to Alan needs his debt or the diagnosis, then settles fact_elena_research_burned", () => {
    const { kernel } = makeKernel();
    const { ep, go, actions } = toConfession(kernel);
    expect(actions()).not.toContain("turn_to_alan");
    // the diagnosis (a medicine check) unlocks the persuasion without a roll
    const row = kernel.sql.all<{ state: string }>("SELECT state FROM episodes WHERE episode_id = ?", ep)[0]!;
    const st = JSON.parse(row.state);
    st.clues.push("c_ashcough");
    kernel.sql.run("UPDATE episodes SET state = ? WHERE episode_id = ?", JSON.stringify(st), ep);
    expect(actions()).toContain("turn_to_alan");
    go("interact", { target_id: "elena", option_id: "turn_to_alan" });
    // once she agrees, reporting her is no longer on offer
    go("move", { to: "apothecary" });
    go("move", { to: "chapel" });
    expect(actions()).not.toContain('"report"');
    const end = go("talk", { target_id: "alan" });
    expect(end.conclusion.title).toBe("朝の祈り");
    expect(factStatus(kernel, "fact_elena_research_burned")).toBe("established");
  });
});

describe("ruins_door (sequel opened by either well ending)", () => {
  it("opens when either fact_well_restored or fact_seal_in_chapel is canon, not when the well was closed", () => {
    for (const [fact, open] of [
      [null, false],
      ["fact_well_closed", false],
      ["fact_well_restored", true],
      ["fact_seal_in_chapel", true],
    ] as const) {
      const { kernel } = makeKernel();
      if (fact) establish(kernel, fact);
      expect(session(kernel, "ruins_door").available(), String(fact)).toBe(open);
    }
  });

  it("the prayer opens the door; respecting the warden leads to the tablet and resealing", () => {
    const { kernel } = makeKernel();
    establish(kernel, "fact_seal_in_chapel");
    const p = session(kernel, "ruins_door");
    const { ep, go, actions } = p.start();
    go("talk", { target_id: "wen" });
    go("move", { to: "chapel" });
    go("talk", { target_id: "alan" });
    // the seal stone is in the chapel only in this world's canon
    expect(JSON.stringify(go("investigate", { target_id: "seal_stone" }))).toContain("呼び合っている");
    go("move", { to: "antechamber" });
    go("investigate", { target_id: "inner_door" });
    expect(() => go("move", { to: "hall" })).toThrow(/閉ざされている/);
    setFlag(kernel, ep, "door_open"); // the prayer check
    go("move", { to: "hall" });
    go("talk", { target_id: "warden" });
    expect(actions()).not.toContain("tablet");
    setFlag(kernel, ep, "guardian_permits"); // the respect check
    go("investigate", { target_id: "tablet" });
    expect(p.knows("fact_hill_sleeper")).toBe(true);
    const end = go("interact", { target_id: "warden", option_id: "reseal" });
    expect(end.conclusion.title).toBe("子守唄");
    expect(factStatus(kernel, "fact_ruins_door_sealed")).toBe("established");
  });

  it("taking a grave coin opens the door but wakes the guardians", () => {
    const { kernel } = makeKernel();
    establish(kernel, "fact_well_restored");
    const { go, actions } = session(kernel, "ruins_door").start();
    go("move", { to: "antechamber" });
    go("interact", { target_id: "niches", option_id: "take_coin" });
    go("move", { to: "hall" });
    const r = go("talk", { target_id: "warden" });
    expect(JSON.stringify(r)).toContain("渡し賃ヲ盗ム者");
    // the guardians are now hostile: no peaceful way to the tablet
    expect(actions()).not.toContain("tablet");
    expect(actions()).not.toContain('"fight"');
  });

  it("a character carrying a crest coin can pay the fare", () => {
    const { kernel } = makeKernel();
    establish(kernel, "fact_well_restored");
    const p = session(kernel, "ruins_door");
    const inv = kernel.sql.all<{ value: string }>("SELECT value FROM components WHERE entity_id = ? AND component_type = 'inventory'", p.chr)[0]!;
    const v = JSON.parse(inv.value);
    v.items.old_silver_coin = 1;
    kernel.sql.run("UPDATE components SET value = ? WHERE entity_id = ? AND component_type = 'inventory'", JSON.stringify(v), p.chr);
    const { go } = p.start();
    go("move", { to: "antechamber" });
    go("use_item", { item_id: "old_silver_coin", target_id: "inner_door" });
    expect(() => go("move", { to: "hall" })).not.toThrow();
  });
});
