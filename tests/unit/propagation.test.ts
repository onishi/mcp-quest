import { describe, expect, it } from "vitest";
import { type Kernel, factDefinitionErrors } from "@mcp-quest/kernel";
import { eldiaWorld } from "@mcp-quest/world";
import { makeKernel, newCharacter, newPlayer, rid } from "../helpers/world.js";

// phase 5, 5-3: canon marked to spread becomes a rumour at taverns, inns and guilds
// the morning after, and a character who talks there learns it (`knows`).

const fact = (id: string) => eldiaWorld.facts.find((f) => f.id === id)!;

function world() {
  let now = new Date("2026-12-10T03:00:00Z");
  const { kernel } = makeKernel({ now: () => now });
  const establish = (id: string) =>
    kernel.sql.run(
      "INSERT INTO facts (id, text, status, visibility, source_event_ids, established_at) VALUES (?, ?, 'established', 'public', '[]', ?)",
      id,
      fact(id).text,
      now.toISOString(),
    );
  const nextMorning = () => {
    now = new Date("2026-12-10T19:30:00Z");
    kernel.dailyReport("2026-12-10");
  };
  return { kernel, establish, nextMorning };
}

function play(kernel: Kernel, adventure: string, acc = newPlayer(kernel), chr = newCharacter(kernel, acc)) {
  const s = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: adventure, request_id: rid() }) as any;
  let turn = s.turn as number;
  const go = (action_id: string, parameters: Record<string, string> = {}) => {
    const r = kernel.call(acc, "act", { episode_id: s.episode_id, action_id, parameters, expected_turn: turn, request_id: rid() }) as any;
    turn = r.turn;
    return r;
  };
  const knows = (id: string) => kernel.sql.all("SELECT 1 FROM knowledge WHERE character_id = ? AND fact_id = ?", chr, id).length === 1;
  return { go, knows, acc, chr, ep: s.episode_id as string };
}

describe("spread definitions (phase 5, 5-3)", () => {
  it("only public, non-initial facts spread, to regions with a rumour hub", () => {
    expect(factDefinitionErrors(eldiaWorld)).toEqual([]);
    const bad = {
      ...eldiaWorld,
      facts: eldiaWorld.facts.map((f) =>
        f.id === "fact_well_seal" ? { ...f, spread: { regions: ["riefen"] } } : f.id === "fact_well_closed" ? { ...f, spread: { regions: ["nowhere"] } } : f,
      ),
    };
    const errors = factDefinitionErrors(bad).join("\n");
    expect(errors).toContain("fact_well_seal: a secret fact cannot spread");
    expect(errors).toContain("fact_well_closed: spread to unknown region nowhere");
  });
});

describe("rumours (phase 5, 5-3)", () => {
  it("the morning after, the tavern keeper passes the discovery on once, and the character knows it", () => {
    const { kernel, establish, nextMorning } = world();
    establish("fact_ruins_origin_lullaby");
    const early = play(kernel, "last_drink");
    expect(early.go("talk", { target_id: "gord" })).not.toHaveProperty("rumor_heard"); // not the same day
    nextMorning();
    const p = play(kernel, "last_drink");
    const r = p.go("talk", { target_id: "gord" });
    expect(r.rumor_heard.text).toBe(fact("fact_ruins_origin_lullaby").text);
    expect(p.knows("fact_ruins_origin_lullaby")).toBe(true);
    expect(p.go("talk", { target_id: "gord" })).not.toHaveProperty("rumor_heard"); // told once
  });

  it("a marked fact crosses regions: the Weide ferry news reaches the Riefen guild", () => {
    const { kernel, establish, nextMorning } = world();
    establish("fact_weide_ferry_nele");
    nextMorning();
    const p = play(kernel, "escort_herbs");
    expect(p.go("talk", { target_id: "marta" }).rumor_heard.text).toBe(fact("fact_weide_ferry_nele").text);
  });

  it("people outside the hubs do not pass rumours on, and unmarked canon does not spread", () => {
    const { kernel, establish, nextMorning } = world();
    establish("fact_ruins_origin_lullaby");
    establish("fact_chapel_bell_rings"); // canon, not marked
    nextMorning();
    const p = play(kernel, "glowing_well");
    expect(p.go("talk", { target_id: "wen" })).not.toHaveProperty("rumor_heard");
    const q = play(kernel, "last_drink");
    q.go("talk", { target_id: "gord" });
    expect(q.go("talk", { target_id: "gord" })).not.toHaveProperty("rumor_heard");
    expect(q.knows("fact_chapel_bell_rings")).toBe(false);
  });

  it("what was heard opens a new way: a character who knows the lullaby can sing the seal back to sleep", () => {
    const { kernel, establish, nextMorning } = world();
    establish("fact_ruins_origin_lullaby");
    nextMorning();
    const acc = newPlayer(kernel);
    const chr = newCharacter(kernel, acc, "warrior");
    const tavern = play(kernel, "last_drink", acc, chr);
    tavern.go("talk", { target_id: "gord" });
    tavern.go("withdraw");
    kernel.sql.run("UPDATE adventure_credits SET balance = balance + 1 WHERE account_id = ?", acc); // the next day's credit
    const p = play(kernel, "glowing_well", acc, chr);
    p.go("move", { to: "square_night" });
    p.go("talk", { target_id: "rolf_night" });
    p.go("move", { to: "well_bottom" });
    const aff = (kernel.call(acc, "get_actions", { episode_id: p.ep }) as any).affordances;
    expect(aff).toContainEqual(expect.objectContaining({ via: "interact", target_id: "seal_stone", option_id: "sing_lullaby" }));
    const end = p.go("interact", { target_id: "seal_stone", option_id: "sing_lullaby" });
    expect(end.conclusion.title).toBe("結び直された封印");
    expect(end.result.checks).toHaveLength(0);
    // the light's nature still needs the chapel records: the question stays open
    expect(kernel.sql.all("SELECT 1 FROM facts WHERE id = 'fact_well_light_sleep_seal'")).toHaveLength(0);
  });

  it("without the rumour the lullaby is not offered", () => {
    const { kernel } = world();
    const p = play(kernel, "glowing_well");
    p.go("move", { to: "square_night" });
    p.go("talk", { target_id: "rolf_night" });
    p.go("move", { to: "well_bottom" });
    expect(JSON.stringify((kernel.call(p.acc, "get_actions", { episode_id: p.ep }) as any).affordances)).not.toContain("sing_lullaby");
  });
});
