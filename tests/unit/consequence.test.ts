import { describe, expect, it } from "vitest";
import { eldiaWorld } from "@mcp-quest/world";
import { makeKernel, newPlayer, rid } from "../helpers/world.js";

let seq = 0;
/** Record an entity status change the way a scenario's worldEffects does. */
function lose(kernel: any, npc: string, status: string, day: string) {
  const id = `evt_test_${++seq}`;
  kernel.sql.run(
    `INSERT INTO world_events (event_id, type, world_day, payload, caused_by, visibility, rule_version, created_at)
     VALUES (?, 'world.entity_status_changed', ?, ?, '[]', 'public', 'test', ?)`,
    id,
    day,
    JSON.stringify({ entity_id: npc, status, summary: `${npc} の状態が ${status} になった。` }),
    `${day}T05:00:00.000Z`,
  );
  kernel.sql.run("UPDATE entities SET status = ? WHERE id = ?", status, npc);
  return id;
}

function world() {
  let now = new Date("2026-12-10T03:00:00Z");
  const { kernel } = makeKernel({ now: () => now });
  return { kernel, setNow: (d: Date) => (now = d) };
}

describe("world roles (phase 4, 4-2)", () => {
  it("every role names existing NPCs in its own region", () => {
    const npcs = new Map(eldiaWorld.npcs.map((n) => [n.id, n]));
    const regionOf = (npcId: string) => eldiaWorld.locations.find((l) => l.id === npcs.get(npcId)!.location)!.region;
    const ids = new Set<string>();
    for (const r of eldiaWorld.roles) {
      expect(ids.has(r.id), r.id).toBe(false);
      ids.add(r.id);
      expect(r.holders.length, r.id).toBeGreaterThan(0);
      for (const h of [...r.holders, ...(r.successors ?? [])]) {
        expect(npcs.has(h), `${r.id}: ${h}`).toBe(true);
        expect(regionOf(h), `${r.id}: ${h}`).toBe(r.region);
      }
    }
  });
});

describe("daily consequence (phase 4, 4-2)", () => {
  it("a quiet day has no new vacancies and nothing vacant", () => {
    const { kernel, setNow } = world();
    setNow(new Date("2026-12-11T03:00:00Z"));
    const r = kernel.dailyConsequence("2026-12-10") as any;
    expect(r).toMatchObject({ quiet: true, new_vacancies: [], unassigned_losses: [], cut_short: [], vacant_roles: [] });
    expect(kernel.dailyConsequence("2026-12-10")).toMatchObject({ replayed: true });
  });

  it("reports the role a missing NPC leaves, with the event, the need and a living successor", () => {
    const { kernel, setNow } = world();
    const ev = lose(kernel, "npc_elena", "missing", "2026-12-10");
    setNow(new Date("2026-12-11T03:00:00Z"));
    const r = kernel.dailyConsequence("2026-12-10") as any;
    expect(r.quiet).toBe(false);
    expect(r.new_vacancies).toEqual([
      expect.objectContaining({
        role_id: "role_riefen_healer",
        region: "riefen",
        lost: [{ npc: "npc_elena", name: expect.any(String), status: "missing" }],
        successors: [{ npc: "npc_lila", name: expect.any(String) }],
        source_event_ids: [ev],
      }),
    ]);
    expect(r.vacant_roles.map((v: any) => v.role_id)).toEqual(["role_riefen_healer"]);
    // The next day it is still vacant, but no longer new.
    setNow(new Date("2026-12-12T03:00:00Z"));
    const next = kernel.dailyConsequence("2026-12-11") as any;
    expect(next.new_vacancies).toEqual([]);
    expect(next.vacant_roles.map((v: any) => v.role_id)).toEqual(["role_riefen_healer"]);
  });

  it("an NPC without a role is reported separately; a dead successor is not offered", () => {
    const { kernel, setNow } = world();
    lose(kernel, "npc_lila", "dead", "2026-12-10");
    lose(kernel, "npc_elena", "departed", "2026-12-10");
    lose(kernel, "npc_tobi", "missing", "2026-12-10");
    setNow(new Date("2026-12-11T03:00:00Z"));
    const r = kernel.dailyConsequence("2026-12-10") as any;
    expect(r.new_vacancies[0]).toMatchObject({ role_id: "role_riefen_healer", successors: [] });
    expect(r.unassigned_losses.map((u: any) => [u.npc, u.status]).sort()).toEqual([["npc_lila", "dead"], ["npc_tobi", "missing"]]);
  });

  it("collects adventures cut short by a lost dependency that day", () => {
    const { kernel, setNow } = world();
    const acc = newPlayer(kernel);
    const chr = (kernel.call(acc, "create_character", { name: "テスト", race: "human", class: "warrior", request_id: rid() }) as any).character.character_id;
    const st = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: "missing_herbalist", request_id: rid() }) as any;
    lose(kernel, "npc_elena", "dead", "2026-12-10");
    kernel.call(acc, "act", { episode_id: st.episode_id, action_id: "attempt", parameters: { intent: "辺りを見回す" }, expected_turn: st.turn ?? 0, request_id: rid() });
    expect(kernel.sql.all<any>("SELECT status FROM episodes WHERE episode_id = ?", st.episode_id)[0].status).toBe("completed");
    setNow(new Date("2026-12-11T03:00:00Z"));
    const r = kernel.dailyConsequence("2026-12-10") as any;
    expect(r.cut_short).toEqual([{ scenario: "missing_herbalist", count: 1, lost: ["npc_elena"] }]);
  });
});
