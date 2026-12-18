import { describe, expect, it } from "vitest";
import { makeKernel, newCharacter, newPlayer, rid } from "../helpers/world.js";

// phase 5, 5-4: asking about what the world has not defined is recorded, never answered in play.

function start(kernel: any, acc = newPlayer(kernel)) {
  const chr = newCharacter(kernel, acc);
  const s = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: "glowing_well", request_id: rid() }) as any;
  let turn = s.turn as number;
  const go = (action_id: string, parameters: Record<string, string> = {}) => {
    const r = kernel.call(acc, "act", { episode_id: s.episode_id, action_id, parameters, expected_turn: turn, request_id: rid() }) as any;
    turn = r.turn;
    return r;
  };
  return { go, acc, ep: s.episode_id as string };
}

describe("inquiries (phase 5, 5-4)", () => {
  it("records the subject without answering, spends no dice or story budget, and changes nothing", () => {
    const { kernel } = makeKernel();
    const p = start(kernel);
    const before = kernel.sql.all("SELECT id, status FROM facts ORDER BY id");
    const r = p.go("inquire", { subject: "北の山脈の向こうに何があるか", kind: "place" });
    expect(r.narrative_license.level).toBe("unknown");
    expect(r.improvised.inquiry).toEqual({ subject: "北の山脈の向こうに何があるか", kind: "place", recorded: true });
    expect(r.result.checks).toEqual([]);
    expect(r.revealed_clues).toEqual([]);
    expect(kernel.sql.all("SELECT id, status FROM facts ORDER BY id")).toEqual(before);
    const row = kernel.sql.all<any>("SELECT structured_intent FROM feature_requests")[0];
    expect(JSON.parse(row.structured_intent)).toMatchObject({ kind: "inquiry", topic: "place", subject: "北の山脈の向こうに何があるか", region: "riefen", scenario: "glowing_well" });
  });

  it("is listed for the GM and summarised for operators by subject and players", () => {
    const { kernel } = makeKernel();
    const a = start(kernel);
    const b = start(kernel);
    const actions = kernel.call(a.acc, "get_actions", { episode_id: a.ep }) as any;
    expect(actions.actions.map((x: any) => x.action_id)).toContain("inquire");
    a.go("inquire", { subject: "竜の山", kind: "place" });
    a.go("inquire", { subject: "竜 の山", kind: "place" });
    b.go("inquire", { subject: "竜の山", kind: "place" });
    b.go("inquire", { subject: "井戸を掘った人", kind: "person" });
    const sum = kernel.inquirySummary();
    expect(sum[0]).toMatchObject({ subject: "竜の山", kind: "place", region: "riefen", count: 3, players: 2 });
    expect(sum).toHaveLength(2);
  });

  it("at most three a day per account are recorded, and they do not use up the daily feature request", () => {
    const { kernel } = makeKernel();
    const p = start(kernel);
    for (let i = 0; i < 3; i++) expect(p.go("inquire", { subject: `謎${i}` }).improvised.inquiry.recorded).toBe(true);
    expect(p.go("inquire", { subject: "謎4" }).improvised.inquiry.recorded).toBe(false);
    expect(kernel.sql.all("SELECT 1 FROM feature_requests")).toHaveLength(3);
    let err: any;
    try {
      p.go("summon_dragon", {});
    } catch (e) {
      err = e;
    }
    expect(err.details.feature_request.recorded).toBe(true);
  });

  it("needs a subject", () => {
    const { kernel } = makeKernel();
    const p = start(kernel);
    expect(() => p.go("inquire", {})).toThrow(/subject/);
  });

  it("the GM is told to send it and not to invent an answer", async () => {
    const { GM_INSTRUCTIONS } = await import("@mcp-quest/kernel");
    expect(GM_INSTRUCTIONS).toContain("inquire で送る");
    expect(GM_INSTRUCTIONS).toContain("答えや手がかりを作らない");
  });
});
