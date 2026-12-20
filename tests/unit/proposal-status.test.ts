import { describe, expect, it } from "vitest";
import { makeKernel, newCharacter, newPlayer, rid } from "../helpers/world.js";

// phase 6, 6-3: the proposer sees how their proposal is doing, and the GM hears once when it was released.

function propose(kernel: any, wish: string, acc = newPlayer(kernel)) {
  const chr = newCharacter(kernel, acc);
  const s = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: "glowing_well", request_id: rid() }) as any;
  const r = kernel.call(acc, "act", { episode_id: s.episode_id, action_id: "propose", parameters: { wish, kind: "companion" }, expected_turn: s.turn, request_id: rid() }) as any;
  return { acc, chr, id: r.improvised.proposal.id as string };
}

const OP = "access:op@example.com";
const RELEASE = ["triaged", "planned", "in_progress", "testing", "review", "released"];

describe("telling the proposer (phase 6, 6-3)", () => {
  it("get_my_account lists the player's own proposals with a player-facing state and the note, nothing of the operator", () => {
    const { kernel } = makeKernel();
    const { acc, id } = propose(kernel, "スライムを連れ歩きたい");
    let mine = (kernel.call(acc, "get_my_account", {}) as any).my_proposals;
    expect(mine).toEqual([{ id, wish: "スライムを連れ歩きたい", kind: "companion", world_day: expect.any(String), status: "submitted", status_text: expect.stringContaining("受け付け") }]);
    kernel.setFeatureRequestStatus(OP, id, "triaged", "内部の理由メモ", "仲間の仕組みとして検討を始めました");
    kernel.setFeatureRequestStatus(OP, id, "planned", "次の理由メモ");
    mine = (kernel.call(acc, "get_my_account", {}) as any).my_proposals;
    expect(mine[0]).toMatchObject({ status: "planned", note: "仲間の仕組みとして検討を始めました" });
    const text = JSON.stringify(kernel.call(acc, "get_my_account", {}));
    expect(text).not.toContain("理由メモ");
    expect(text).not.toContain("op@example.com");
  });

  it("only the player's own proposals, not unsupported actions or other players'", () => {
    const { kernel } = makeKernel();
    const a = propose(kernel, "竜に乗りたい");
    propose(kernel, "他人の要望");
    kernel.sql.run(
      "INSERT INTO feature_requests (id, account_id, world_day, structured_intent, status, created_at) VALUES ('u1', ?, '2026-12-01', ?, 'submitted', '2026-12-01T00:00:00Z')",
      a.acc,
      JSON.stringify({ action_id: "summon", parameters: {} }),
    );
    const mine = (kernel.call(a.acc, "get_my_account", {}) as any).my_proposals;
    expect(mine.map((p: any) => p.wish)).toEqual(["竜に乗りたい"]);
  });

  it("a merged proposal follows its canonical request without showing the other player's words", () => {
    const { kernel } = makeKernel();
    const root = propose(kernel, "スライムを仲間にしたい");
    const dup = propose(kernel, "魔物を連れて歩きたい");
    kernel.mergeFeatureRequest(OP, dup.id, root.id, "同じ内容");
    kernel.setFeatureRequestStatus(OP, root.id, "triaged", "整理した", "仲間の仕組みとしてまとめて検討します");
    const mine = (kernel.call(dup.acc, "get_my_account", {}) as any).my_proposals;
    expect(mine).toEqual([expect.objectContaining({ id: dup.id, wish: "魔物を連れて歩きたい", status: "triaged", merged: true, note: "仲間の仕組みとしてまとめて検討します" })]);
    expect(JSON.stringify(mine)).not.toContain("スライム");
    expect(JSON.stringify(mine)).not.toContain(root.id);
  });

  it("resume_game hands the GM a released proposal once, for every proposer of a merged request", () => {
    const { kernel } = makeKernel();
    const root = propose(kernel, "スライムを仲間にしたい");
    const dup = propose(kernel, "魔物を連れて歩きたい");
    kernel.mergeFeatureRequest(OP, dup.id, root.id, "同じ内容");
    expect((kernel.call(root.acc, "resume_game", {}) as any).proposal_news).toBeUndefined();
    for (const to of RELEASE) kernel.setFeatureRequestStatus(OP, root.id, to, `進める ${to}`, to === "released" ? "仲間の仕組みが加わりました" : undefined, { title: "魔物の仲間", summary: "手なずけた魔物を連れて冒険できるようになった。" });
    expect((kernel.call(root.acc, "resume_game", {}) as any).proposal_news).toEqual([{ wish: "スライムを仲間にしたい", note: "仲間の仕組みが加わりました" }]);
    expect((kernel.call(root.acc, "resume_game", {}) as any).proposal_news).toBeUndefined();
    expect((kernel.call(dup.acc, "resume_game", {}) as any).proposal_news).toEqual([{ wish: "魔物を連れて歩きたい", note: "仲間の仕組みが加わりました" }]);
    expect((kernel.call(dup.acc, "get_my_account", {}) as any).my_proposals[0]).toMatchObject({ status: "released", status_text: "世界に加わりました" });
  });

  it("a rejected proposal is shown in get_my_account but not pushed to the GM", () => {
    const { kernel } = makeKernel();
    const p = propose(kernel, "空を飛びたい");
    kernel.setFeatureRequestStatus(OP, p.id, "rejected", "世界観に合わない", "いまの世界では扱わないことにしました");
    expect((kernel.call(p.acc, "resume_game", {}) as any).proposal_news).toBeUndefined();
    expect((kernel.call(p.acc, "get_my_account", {}) as any).my_proposals[0]).toMatchObject({ status: "rejected", note: "いまの世界では扱わないことにしました" });
  });
});
