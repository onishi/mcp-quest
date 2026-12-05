import { describe, expect, it } from "vitest";
import { catalogOf, factDefinitionErrors, Kernel } from "@mcp-quest/kernel";
import { compileScenario } from "@mcp-quest/scenario-dsl";
import { eldiaWorld } from "@mcp-quest/world";
import silentBell from "../../world/scenarios/silent_bell.json" with { type: "json" };
import { compiled, makeKernel, newCharacter, newPlayer, rid } from "../helpers/world.js";

type S = { go(action_id: string, parameters?: Record<string, string>): any };
function session(kernel: Kernel, acc: string, chr: string, adventure: string): S {
  const s = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: adventure, request_id: rid() }) as any;
  let turn = s.turn as number;
  return {
    go(action_id, parameters = {}) {
      const r = kernel.call(acc, "act", { episode_id: s.episode_id, action_id, parameters, expected_turn: turn, request_id: rid() }) as any;
      turn = r.turn;
      return r;
    },
  };
}

function ringAfterReconciling(s: S) {
  s.go("talk", { target_id: "alan" });
  s.go("talk", { target_id: "alan" });
  s.go("move", { to: "belfry" });
  s.go("investigate", { target_id: "bell" });
  s.go("move", { to: "chapel" });
  s.go("talk", { target_id: "alan" });
  s.go("move", { to: "square" });
  s.go("talk", { target_id: "wen" });
  s.go("talk", { target_id: "wen" });
  s.go("move", { to: "smithy" });
  s.go("talk", { target_id: "bran" });
  s.go("interact", { target_id: "bran", option_id: "tell_winter" });
  s.go("move", { to: "chapel" });
  s.go("interact", { target_id: "alan", option_id: "tell_alan" });
  s.go("move", { to: "belfry" });
  return s.go("interact", { target_id: "bell", option_id: "ring" });
}

function waitForOwlets(s: S) {
  s.go("talk", { target_id: "alan" });
  s.go("talk", { target_id: "alan" });
  s.go("move", { to: "belfry" });
  s.go("investigate", { target_id: "owl_nest" });
  s.go("move", { to: "chapel" });
  s.go("move", { to: "square" });
  s.go("talk", { target_id: "tobi" });
  s.go("move", { to: "chapel" });
  return s.go("interact", { target_id: "alan", option_id: "postpone" });
}

const factRow = (kernel: Kernel, id: string) =>
  kernel.consoleSnapshot().facts.find((f) => f.id === id) as { status: string; superseded_by: string | null } | undefined;

describe("exclusive fact groups (first ending is canon)", () => {
  it("a later ending in the same group stays the character's personal history", () => {
    const { kernel } = makeKernel();
    const a = newPlayer(kernel);
    const ca = newCharacter(kernel, a);
    const b = newPlayer(kernel);
    const cb = newCharacter(kernel, b, "mage");

    const first = ringAfterReconciling(session(kernel, a, ca, "silent_bell"));
    expect(first.conclusion.world_changes).toContain("光の教会の鐘が、十年ぶりに鳴った。");

    const second = waitForOwlets(session(kernel, b, cb, "silent_bell"));
    expect(second.conclusion.title).toBe("巣立ちを待つ鐘");
    expect(second.conclusion.world_changes).toEqual([]);

    expect(factRow(kernel, "fact_chapel_bell_rings")?.status).toBe("established");
    expect(factRow(kernel, "fact_belfry_owls")?.status).toBe("personal");
    // B remembers their own ending; the world news does not report it
    const sheetB = (kernel.call(b, "get_character", { character_id: cb }) as any).character;
    expect(sheetB.known_facts.map((f: any) => f.id)).toContain("fact_belfry_owls");
    const news = (kernel.call(b, "resume_game", { character_id: cb }) as any).world_news as string[];
    expect(news).toContain("光の教会の鐘が、十年ぶりに鳴った。");
    expect(news.join("")).not.toContain("メンフクロウ");
    // a personal-history event is recorded for B, visible to participants only
    const ev = kernel.sql.all<{ visibility: string }>("SELECT visibility FROM world_events WHERE type = 'character.personal_history'");
    expect(ev).toEqual([{ visibility: "participants" }]);
  });

  it("the same ending reached again teaches the fact without a second world event", () => {
    const { kernel } = makeKernel();
    const a = newPlayer(kernel);
    const ca = newCharacter(kernel, a);
    const b = newPlayer(kernel);
    const cb = newCharacter(kernel, b);
    ringAfterReconciling(session(kernel, a, ca, "silent_bell"));
    const again = ringAfterReconciling(session(kernel, b, cb, "silent_bell"));
    expect(again.conclusion.world_changes).toEqual([]);
    const sheetB = (kernel.call(b, "get_character", { character_id: cb }) as any).character;
    expect(sheetB.known_facts.map((f: any) => f.id)).toContain("fact_chapel_bell_rings");
    expect(kernel.sql.all("SELECT 1 FROM world_events WHERE type = 'world.fact_established' AND payload LIKE '%fact_chapel_bell_rings%'")).toHaveLength(1);
  });
});

describe("reconciling stored facts at init", () => {
  it("keeps the earliest goblin ending as canon, supersedes the old fact, and is idempotent", () => {
    const { kernel, sql } = makeKernel();
    sql.run(
      "INSERT INTO facts (id, text, status, visibility, established_at) VALUES ('fact_goblins_driven_out', 'x', 'established', 'public', '2026-12-01T00:00:00Z')",
    );
    sql.run(
      "INSERT INTO facts (id, text, status, visibility, established_at) VALUES ('fact_goblins_relocated', 'y', 'established', 'public', '2026-12-02T00:00:00Z')",
    );
    expect(factRow(kernel, "fact_goblins_in_mine")?.status).toBe("established");

    const restarted = new Kernel({ sql, world: eldiaWorld, scenarios: compiled.scenarios });
    restarted.init();
    expect(factRow(restarted, "fact_goblins_driven_out")).toMatchObject({ status: "established", superseded_by: null });
    expect(factRow(restarted, "fact_goblins_relocated")).toMatchObject({ status: "personal", superseded_by: "fact_goblins_driven_out" });
    expect(factRow(restarted, "fact_goblins_in_mine")).toMatchObject({ status: "superseded", superseded_by: "fact_goblins_driven_out" });
    const events = () => sql.all<{ payload: string; visibility: string }>("SELECT payload, visibility FROM world_events WHERE type = 'world.fact_superseded'");
    expect(events()).toHaveLength(2);
    expect(events().find((e) => e.payload.includes("exclusive_group"))?.visibility).toBe("private");

    const again = new Kernel({ sql, world: eldiaWorld, scenarios: compiled.scenarios });
    again.init();
    expect(events()).toHaveLength(2);
    // a superseded fact is no longer current for eligibility checks, but stays readable as history
    expect(sql.all("SELECT 1 FROM facts WHERE id = 'fact_goblins_in_mine'")).toHaveLength(1);
  });
});

describe("fact definition checks", () => {
  it("rejects a resolution that sets two facts of the same exclusive group", async () => {
    const bad = structuredClone(silentBell) as any;
    bad.resolutions.find((r: any) => r.id === "r_reconciled").worldEffects.push({ op: "set_fact", fact: "fact_belfry_owls" });
    const r = await compileScenario(bad, catalogOf(eldiaWorld));
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).toContain("same exclusive group bell_fate");
  });

  it("rejects supersedes that point at unknown facts, at themselves, or inside their own group", () => {
    const world = {
      ...eldiaWorld,
      facts: [
        { id: "a", text: "a", visibility: "public" as const, group: "g", supersedes: ["b", "a", "zzz"] },
        { id: "b", text: "b", visibility: "public" as const, group: "g" },
      ],
    };
    const errors = factDefinitionErrors(world).join("\n");
    expect(errors).toContain("supersedes b of the same group");
    expect(errors).toContain("supersedes itself");
    expect(errors).toContain("unknown fact zzz");
    expect(factDefinitionErrors(eldiaWorld)).toEqual([]);
  });
});
