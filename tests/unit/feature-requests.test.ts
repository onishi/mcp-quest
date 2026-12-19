import { describe, expect, it } from "vitest";
import { MIGRATIONS, migrate } from "@mcp-quest/kernel";
import { parseRequestAction, renderRequest } from "../../apps/game/src/console-requests.js";
import { renderSection } from "../../apps/game/src/console.js";
import { makeKernel, newCharacter, newPlayer, rid } from "../helpers/world.js";
import { memorySql } from "../helpers/sqlite.js";

// phase 6, 6-2: feature requests move through spec §10.3 states, duplicates fold into one, operators act with a reason.

function propose(kernel: any, wish: string, kind = "companion", acc = newPlayer(kernel)) {
  const chr = newCharacter(kernel, acc);
  const s = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: "glowing_well", request_id: rid() }) as any;
  const r = kernel.call(acc, "act", { episode_id: s.episode_id, action_id: "propose", parameters: { wish, kind }, expected_turn: s.turn, request_id: rid() }) as any;
  return r.improvised.proposal.id as string;
}

const OP = "access:op@example.com";

describe("feature request states (phase 6, 6-2)", () => {
  it("migration 4 turns old queued feature-type rows into submitted and leaves inquiries and replans alone", () => {
    const sql = memorySql();
    sql.run("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
    MIGRATIONS.slice(0, 3).forEach((m, i) => {
      for (const stmt of m.split(";").map((x) => x.trim()).filter(Boolean)) sql.run(stmt);
      sql.run("INSERT INTO schema_migrations (version, applied_at) VALUES (?, 'x')", i + 1);
    });
    const ins = (id: string, intent: unknown) =>
      sql.run("INSERT INTO feature_requests (id, account_id, world_day, structured_intent, status, created_at) VALUES (?, 'a', '2026-12-01', ?, 'queued', 'x')", id, JSON.stringify(intent));
    ins("f1", { action_id: "summon", parameters: {} });
    ins("f2", { kind: "feature", topic: "companion", wish: "w" });
    ins("q1", { kind: "inquiry", topic: "place", subject: "s" });
    ins("r1", { kind: "replan", scenario: "x", lost_dependencies: [] });
    migrate(sql);
    expect(sql.all("SELECT id, status FROM feature_requests ORDER BY id")).toEqual([
      { id: "f1", status: "submitted" },
      { id: "f2", status: "submitted" },
      { id: "q1", status: "queued" },
      { id: "r1", status: "queued" },
    ]);
  });

  it("moves only along the flow, with a reason, and keeps history, audit and the note for the proposer", () => {
    const { kernel } = makeKernel();
    const id = propose(kernel, "スライムを連れ歩きたい");
    expect(() => kernel.setFeatureRequestStatus(OP, id, "released", "早すぎる")).toThrow(/進められません/);
    expect(() => kernel.setFeatureRequestStatus(OP, id, "triaged", "")).toThrow(/理由/);
    kernel.setFeatureRequestStatus(OP, id, "triaged", "仲間の仕組みとして整理", "仲間の仕組みとして検討を始めました");
    kernel.setFeatureRequestStatus(OP, id, "planned", "v0.6 で扱う");
    const d = kernel.featureRequestDetail(id) as any;
    expect(d).toMatchObject({ status: "planned", effective_status: "planned", kind: "companion", text: "スライムを連れ歩きたい", next: ["in_progress", "deferred", "rejected"] });
    expect(d.history.map((h: any) => [h.from_status, h.to_status, h.actor])).toEqual([
      ["submitted", "triaged", OP],
      ["triaged", "planned", OP],
    ]);
    expect(d.history[0].public_note).toBe("仲間の仕組みとして検討を始めました");
    expect((kernel.auditLog() as any[]).filter((a) => a.action === "feature_request.status")).toHaveLength(2);
    // terminal states stay
    kernel.setFeatureRequestStatus(OP, id, "rejected", "見送り");
    expect(() => kernel.setFeatureRequestStatus(OP, id, "triaged", "戻してみる")).toThrow(/進められません/);
  });

  it("folds duplicates (with their own duplicates) into a canonical request; the queue counts players", () => {
    const { kernel } = makeKernel();
    const a = propose(kernel, "スライムを飼いたい");
    const b = propose(kernel, "魔物を仲間にしたい");
    const c = propose(kernel, "モンスターをペットに");
    const other = propose(kernel, "薬を作りたい", "crafting");
    kernel.mergeFeatureRequest(OP, c, b, "同じ要望");
    expect(() => kernel.mergeFeatureRequest(OP, a, c, "重複へは不可")).toThrow(/まとめ先も重複/);
    kernel.mergeFeatureRequest(OP, b, a, "同じ要望");
    expect(() => kernel.mergeFeatureRequest(OP, a, a, "自分自身へ")).toThrow(/同じ要望/);
    expect(() => kernel.setFeatureRequestStatus(OP, c, "triaged", "重複は動かさない")).toThrow(/まとめ先/);
    const q = kernel.featureRequestQueue() as any[];
    expect(q.map((x) => x.id).sort()).toEqual([a, other].sort());
    expect(q.find((x) => x.id === a)).toMatchObject({ players: 3, merged: 2, status: "submitted" });
    kernel.setFeatureRequestStatus(OP, a, "triaged", "仲間として整理");
    expect((kernel.featureRequestDetail(c) as any)).toMatchObject({ canonical_id: a, effective_status: "triaged", next: [] });
    expect((kernel.featureRequestDetail(a) as any).duplicates.map((x: any) => x.id).sort()).toEqual([b, c].sort());
    expect((kernel.consoleSnapshot() as any).stats.queued_feature_requests).toBe(1); // only "other" is still submitted
  });

  it("inquiries are not feature requests and cannot be moved", () => {
    const { kernel } = makeKernel();
    kernel.sql.run("INSERT INTO feature_requests (id, account_id, world_day, structured_intent, status, created_at) VALUES ('q1', 'a', '2026-12-01', ?, 'queued', 'x')", JSON.stringify({ kind: "inquiry", subject: "s" }));
    expect(() => kernel.featureRequestDetail("q1")).toThrow(/見つかりません/);
    expect(kernel.featureRequestQueue()).toEqual([]);
  });
});

describe("console feature requests (phase 6, 6-2)", () => {
  const evil = `<script>alert(1)</script>`;

  it("validates the operator's form", () => {
    const f = (o: Record<string, string>) => {
      const fd = new FormData();
      for (const [k, v] of Object.entries(o)) fd.set(k, v);
      return fd;
    };
    expect(parseRequestAction("/console/requests/frq_1/status", f({ to: "triaged", reason: "整理した" }))).toEqual({ op: "featureStatus", requestId: "frq_1", to: "triaged", reason: "整理した" });
    expect(parseRequestAction("/console/requests/frq_1/status", f({ to: "merged", reason: "整理した" }))).toEqual({ error: "状態が不正です。" });
    expect(parseRequestAction("/console/requests/frq_1/status", f({ to: "triaged", reason: "a" }))).toHaveProperty("error");
    expect(parseRequestAction("/console/requests/frq_1/status", f({ to: "triaged", reason: "整理した", public_note: "x".repeat(201) }))).toHaveProperty("error");
    expect(parseRequestAction("/console/requests/frq_1/merge", f({ into: "../x", reason: "同じ" }))).toHaveProperty("error");
    expect(parseRequestAction("/console/requests/frq_1/delete", f({ reason: "消す" }))).toEqual({ error: "不明な操作です。" });
  });

  it("escapes player text in the queue and on the request page", () => {
    const { kernel } = makeKernel();
    const id = propose(kernel, evil);
    const list = renderSection(kernel.consoleSnapshot() as any, { sub: "op" }, "dev", "feature-requests") ?? "";
    expect(list).not.toContain(evil);
    expect(list).toContain(`/console/requests/${id}`);
    const page = renderRequest(kernel.featureRequestDetail(id) as any);
    expect(page).not.toContain(evil);
    expect(page).toContain(`action="/console/requests/${id}/status"`);
    expect(page).toContain('name="reason" required');
  });
});
