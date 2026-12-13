import { describe, expect, it } from "vitest";
import { eldiaWorld } from "@mcp-quest/world";
import { factReachability } from "../../scripts/fact-reachability.js";
import { compiled, makeKernel, newPlayer, rid } from "../helpers/world.js";

const fact = (id: string) => eldiaWorld.facts.find((f) => f.id === id)!;

/** A world where Greta quit the ferry on 2026-12-10 (the weide_bridge ending that reports her). */
function world() {
  let now = new Date("2026-12-10T03:00:00Z");
  const { kernel } = makeKernel({ now: () => now });
  const ev = "evt_greta_left";
  kernel.sql.run(
    "INSERT INTO facts (id, text, status, visibility, source_event_ids, established_at) VALUES ('fact_greta_left_ferry', ?, 'established', 'public', ?, ?)",
    fact("fact_greta_left_ferry").text,
    JSON.stringify([ev]),
    now.toISOString(),
  );
  for (const id of ["fact_weide_road_open"])
    kernel.sql.run("INSERT OR REPLACE INTO facts (id, text, status, visibility, source_event_ids, established_at) VALUES (?, ?, 'established', 'public', '[]', ?)", id, fact(id).text, now.toISOString());
  return { kernel, ev, setNow: (d: Date) => (now = d) };
}

function play(kernel: any, acc: string, chr: string) {
  const s = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: "weide_ferry_successor", request_id: rid() }) as any;
  let turn = s.turn as number;
  return (action_id: string, parameters: Record<string, string> = {}) => {
    const r = kernel.call(acc, "act", { episode_id: s.episode_id, action_id, parameters, expected_turn: turn, request_id: rid() }) as any;
    turn = r.turn;
    return r;
  };
}

const available = (kernel: any, acc: string, chr: string) =>
  ((kernel.call(acc, "get_adventures", { character_id: chr }) as any).adventures as any[]).find((a) => a.adventure_id === "weide_ferry_successor")?.available;

describe("successor adventures (phase 4, 4-3)", () => {
  it("the ferry vacancy fact is reachable (Greta can quit), so the successor adventure can start", () => {
    const r = factReachability(eldiaWorld, compiled.scenarios);
    expect(r.reachableFacts.has("fact_weide_ferry_vacant")).toBe(true);
    expect(r.deadScenarios).not.toContain("weide_ferry_successor");
  });

  it("the morning after the ferry is left, the vacancy becomes canon and the successor adventure opens", () => {
    const { kernel, ev, setNow } = world();
    const acc = newPlayer(kernel);
    const chr = (kernel.call(acc, "create_character", { name: "テスト", race: "human", class: "warrior", request_id: rid() }) as any).character.character_id;
    expect(available(kernel, acc, chr)).toBe(false); // not on the same day
    setNow(new Date("2026-12-10T19:30:00Z")); // 04:30 JST, world day 2026-12-11
    const r = kernel.dailyConsequence("2026-12-10") as any;
    expect(r.new_vacancies).toEqual([expect.objectContaining({ role_id: "role_weide_ferry", source_event_ids: [ev] })]);
    expect(r.established_facts).toEqual(["fact_weide_ferry_vacant"]);
    expect(available(kernel, acc, chr)).toBe(true);
    // idempotent: a rerun does not establish it again
    expect(kernel.dailyConsequence("2026-12-10")).toMatchObject({ replayed: true });
    expect(kernel.sql.all<any>("SELECT COUNT(*) AS n FROM world_events WHERE type = 'world.fact_established'")[0].n).toBe(1);
  });

  it("without dice, Nele takes the ferry over: the vacancy is superseded and the role is filled", () => {
    const { kernel, setNow } = world();
    setNow(new Date("2026-12-10T19:30:00Z"));
    kernel.dailyConsequence("2026-12-10");
    const acc = newPlayer(kernel);
    const chr = (kernel.call(acc, "create_character", { name: "テスト", race: "human", class: "warrior", request_id: rid() }) as any).character.character_id;
    const go = play(kernel, acc, chr);
    go("talk", { target_id: "ines" });
    go("move", { to: "ferry" });
    expect(go("investigate", { target_id: "hut" }).result.checks).toHaveLength(0);
    go("move", { to: "town" });
    const end = go("interact", { target_id: "nele", option_id: "show_marks" });
    expect(end.progress.episode_complete).toBe(true);
    expect(end.conclusion.title).toBe("小さな櫂");
    expect(end.conclusion.world_changes).toContain(fact("fact_weide_ferry_nele").text);
    const status = (id: string) => kernel.sql.all<any>("SELECT status FROM facts WHERE id = ?", id)[0]?.status;
    expect(status("fact_weide_ferry_nele")).toBe("established");
    expect(status("fact_weide_ferry_vacant")).toBe("superseded");
    setNow(new Date("2026-12-11T19:30:00Z"));
    const next = kernel.dailyConsequence("2026-12-11") as any;
    expect(next.vacant_roles.map((v: any) => v.role_id)).not.toContain("role_weide_ferry");
    // closed for everyone once someone took it over
    const acc2 = newPlayer(kernel);
    const chr2 = (kernel.call(acc2, "create_character", { name: "別人", race: "elf", class: "thief", request_id: rid() }) as any).character.character_id;
    expect(available(kernel, acc2, chr2)).toBe(false);
  });

  it("without dice, the town strings a rope ferry with Nele's help", () => {
    const { kernel, setNow } = world();
    setNow(new Date("2026-12-10T19:30:00Z"));
    kernel.dailyConsequence("2026-12-10");
    const acc = newPlayer(kernel);
    const chr = (kernel.call(acc, "create_character", { name: "テスト", race: "dwarf", class: "cleric", request_id: rid() }) as any).character.character_id;
    const go = play(kernel, acc, chr);
    go("talk", { target_id: "ines" });
    go("move", { to: "town" });
    go("interact", { target_id: "nele", option_id: "row_rope" });
    const end = go("interact", { target_id: "clerk", option_id: "show_rope" });
    expect(end.conclusion.title).toBe("川をまたぐ綱");
    expect(end.conclusion.world_changes).toContain(fact("fact_weide_rope_ferry").text);
  });

  it("a role already vacant before 4-3 (an older day) still gets its vacancy fact on the next run", () => {
    const { kernel, ev, setNow } = world();
    // The day Greta quit was processed before 4-3 existed: only later days are pending.
    kernel.sql.run("UPDATE facts SET established_at = '2026-12-01T03:00:00.000Z' WHERE id = 'fact_greta_left_ferry'");
    setNow(new Date("2026-12-10T19:30:00Z"));
    const r = kernel.dailyConsequence("2026-12-10") as any;
    expect(r.new_vacancies).toEqual([]);
    expect(r.vacant_roles.map((v: any) => v.role_id)).toEqual(["role_weide_ferry"]);
    expect(r.established_facts).toEqual(["fact_weide_ferry_vacant"]);
    const e = kernel.sql.all<any>("SELECT caused_by FROM world_events WHERE type = 'world.fact_established'")[0];
    expect(JSON.parse(e.caused_by)).toEqual([ev]);
  });
});
