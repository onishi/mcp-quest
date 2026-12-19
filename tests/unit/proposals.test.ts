import { describe, expect, it } from "vitest";
import { GM_INSTRUCTIONS, TOOL_BY_NAME } from "../../packages/kernel/src/tools.js";
import { makeKernel, newCharacter, newPlayer, rid } from "../helpers/world.js";

// phase 6, 6-1: a wish for a lasting mechanic the game does not have is recorded in the player's words, never granted in play.

function start(kernel: any, acc = newPlayer(kernel)) {
  const chr = newCharacter(kernel, acc);
  const s = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: "glowing_well", request_id: rid() }) as any;
  let turn = s.turn as number;
  const go = (action_id: string, parameters: Record<string, string> = {}) => {
    const r = kernel.call(acc, "act", { episode_id: s.episode_id, action_id, parameters, expected_turn: turn, request_id: rid() }) as any;
    turn = r.turn;
    return r;
  };
  return { go, acc, chr, ep: s.episode_id as string };
}

const WISH = "森のスライムを飼いならして、連れて歩きたい";

describe("proposals (phase 6, 6-1)", () => {
  it("records the wish in the player's words, grants nothing, spends no dice or story budget", () => {
    const { kernel } = makeKernel();
    const p = start(kernel);
    const before = { facts: kernel.sql.all("SELECT id, status FROM facts ORDER BY id"), sheet: kernel.call(p.acc, "get_character", { character_id: p.chr }) };
    const obs = kernel.call(p.acc, "observe", { episode_id: p.ep }) as any;
    const r = p.go("propose", { wish: WISH, kind: "companion" });
    expect(r.narrative_license.level).toBe("research");
    expect(r.narrative_license.must_not.join()).toContain("使えるようになった");
    expect(r.improvised.proposal).toMatchObject({ wish: WISH, kind: "companion", recorded: true });
    expect(r.improvised.proposal.id).toMatch(/^frq_/);
    expect(r.result.checks).toEqual([]);
    expect(kernel.sql.all("SELECT id, status FROM facts ORDER BY id")).toEqual(before.facts);
    expect(kernel.call(p.acc, "get_character", { character_id: p.chr })).toEqual(before.sheet);
    expect((kernel.call(p.acc, "observe", { episode_id: p.ep }) as any).progress.story_turn).toBe(obs.progress.story_turn);
    const row = kernel.sql.all<any>("SELECT structured_intent, status FROM feature_requests")[0];
    expect(row.status).toBe("submitted");
    expect(JSON.parse(row.structured_intent)).toMatchObject({ kind: "feature", topic: "companion", wish: WISH, region: "riefen", scenario: "glowing_well" });
  });

  it("one a day, shared with unsupported actions; inquiries and replans do not use it up", () => {
    const { kernel } = makeKernel();
    const p = start(kernel);
    p.go("inquire", { subject: "北の山脈" });
    kernel.sql.run(
      "INSERT INTO feature_requests (id, account_id, episode_id, world_day, structured_intent, status, created_at) VALUES ('frq_x', ?, ?, ?, ?, 'queued', ?)",
      p.acc,
      p.ep,
      (kernel as any).today(),
      JSON.stringify({ kind: "replan", scenario: "glowing_well", lost_dependencies: [] }),
      new Date().toISOString(),
    );
    expect(p.go("propose", { wish: WISH }).improvised.proposal.recorded).toBe(true);
    const again = p.go("propose", { wish: "薬草から薬を作りたい", kind: "crafting" });
    expect(again.improvised.proposal.recorded).toBe(false);
    expect(again.narrative_license.level).toBe("research");
    let err: any;
    try {
      p.go("summon_dragon", {});
    } catch (e) {
      err = e;
    }
    expect(err.details.feature_request.recorded).toBe(false);
  });

  it("an unknown kind becomes other; a wish is required and cut to 200 chars", () => {
    const { kernel } = makeKernel();
    const p = start(kernel);
    expect(() => p.go("propose", { wish: "  " })).toThrow(/wish/);
    const r = p.go("propose", { wish: "あ".repeat(200), kind: "dragon_riding" });
    expect(r.improvised.proposal.kind).toBe("other");
    expect(r.improvised.proposal.wish).toHaveLength(200);
  });

  it("is in the GM's action list and instructions, with the try-first rule", () => {
    const { kernel } = makeKernel();
    const p = start(kernel);
    const actions = kernel.call(p.acc, "get_actions", { episode_id: p.ep }) as any;
    const a = actions.actions.find((x: any) => x.action_id === "propose");
    expect(a.parameters.kind).toContain("companion");
    expect(GM_INSTRUCTIONS).toContain("propose で送る");
    expect(GM_INSTRUCTIONS).toContain("GM の判断で勝手に送らない");
    expect(TOOL_BY_NAME.get("act")!.description).toContain("propose");
  });
});
