import { describe, expect, it } from "vitest";
import { appHandler } from "../../apps/game/src/app.js";
import { parseRequestAction, renderRequest } from "../../apps/game/src/console-requests.js";
import { makeKernel, newCharacter, newPlayer, rid } from "../helpers/world.js";

// phase 6, 6-4: a released request becomes a public invention, in the operators' words, proposers anonymous.

function propose(kernel: any, wish: string, acc = newPlayer(kernel)) {
  const chr = newCharacter(kernel, acc);
  const s = kernel.call(acc, "start_adventure", { character_id: chr, adventure_id: "glowing_well", request_id: rid() }) as any;
  const r = kernel.call(acc, "act", { episode_id: s.episode_id, action_id: "propose", parameters: { wish, kind: "companion" }, expected_turn: s.turn, request_id: rid() }) as any;
  return { acc, id: r.improvised.proposal.id as string };
}

const OP = "access:op@example.com";
const INV = { title: "魔物の仲間", summary: "手なずけた魔物を連れて冒険できるようになった。" };
function toReview(kernel: any, id: string) {
  for (const to of ["triaged", "planned", "in_progress", "testing", "review"]) kernel.setFeatureRequestStatus(OP, id, to, `進める ${to}`);
}

describe("history of inventions (phase 6, 6-4)", () => {
  it("releasing needs a title and a summary, and records a public world event", () => {
    const { kernel, sql } = makeKernel();
    const { id } = propose(kernel, "スライムを連れ歩きたい");
    toReview(kernel, id);
    expect(() => kernel.setFeatureRequestStatus(OP, id, "released", "公開する")).toThrow(/見出し/);
    expect(() => kernel.setFeatureRequestStatus(OP, id, "released", "公開する", undefined, { title: "魔物の仲間", summary: "短い" })).toThrow(/説明/);
    expect(kernel.featureRequestDetail(id)).toMatchObject({ status: "review" });
    const r = kernel.setFeatureRequestStatus(OP, id, "released", "公開する", undefined, { title: " 魔物の\n仲間 ", summary: INV.summary }) as any;
    expect(r.event_id).toMatch(/^evt/);
    const ev = sql.all<{ type: string; visibility: string; account_id: string | null; payload: string }>("SELECT type, visibility, account_id, payload FROM world_events WHERE type = 'invention.released'");
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ visibility: "public", account_id: null });
    expect(JSON.parse(ev[0]!.payload)).toMatchObject({ request_id: id, title: "魔物の 仲間", players: 1 });
    expect((kernel.auditLog() as any[]).find((a) => a.action === "feature_request.status" && a.target === id && JSON.parse(a.details).to === "released")).toBeTruthy();
  });

  it("the public list has the operators' words and the number of adventurers, never the players' words, ids or accounts", () => {
    const { kernel } = makeKernel();
    const root = propose(kernel, "スライムを仲間にしたい");
    const dup = propose(kernel, "魔物を連れて歩きたい");
    kernel.mergeFeatureRequest(OP, dup.id, root.id, "同じ内容");
    toReview(kernel, root.id);
    kernel.setFeatureRequestStatus(OP, root.id, "released", "公開する", undefined, INV);
    const pub = kernel.publicInventions() as any;
    expect(pub.inventions).toEqual([{ world_day: expect.any(String), kind: "companion", title: INV.title, summary: INV.summary, players: 2 }]);
    const text = JSON.stringify(pub);
    for (const bad of ["スライムを", "連れて歩きたい", root.id, dup.id, root.acc, dup.acc]) expect(text).not.toContain(bad);
  });

  it("the console asks for the invention text only when releasing", () => {
    const form = (o: Record<string, string>) => {
      const f = new FormData();
      for (const [k, v] of Object.entries(o)) f.set(k, v);
      return f;
    };
    expect(parseRequestAction("/console/requests/frq_1/status", form({ to: "released", reason: "公開する" }))).toEqual({ error: expect.stringContaining("見出し") });
    expect(parseRequestAction("/console/requests/frq_1/status", form({ to: "released", reason: "公開する", invention_title: "x".repeat(41), invention_summary: "説明" }))).toEqual({ error: expect.stringContaining("40") });
    expect(parseRequestAction("/console/requests/frq_1/status", form({ to: "released", reason: "公開する", invention_title: INV.title, invention_summary: INV.summary }))).toMatchObject({
      op: "featureStatus",
      to: "released",
      inventionTitle: INV.title,
      inventionSummary: INV.summary,
    });
    expect(parseRequestAction("/console/requests/frq_1/status", form({ to: "triaged", reason: "整理する", invention_title: "無視される" }))).not.toHaveProperty("inventionTitle");
    const base = { id: "frq_1", status: "review", effective_status: "review", canonical_id: null, kind: "companion", text: "t", region: null, world_day: "2026-12-20", created_at: "x", duplicates: [], history: [] };
    expect(renderRequest({ ...base, next: ["released", "in_progress", "rejected"] })).toContain('name="invention_title"');
    expect(renderRequest({ ...base, status: "submitted", effective_status: "submitted", next: ["triaged", "deferred", "rejected"] })).not.toContain('name="invention_title"');
  });

  it("the public page escapes the text and says the proposers are anonymous", async () => {
    const evil = "<script>alert(1)</script>";
    const stub = {
      publicInventions: async () => ({
        ok: true,
        result: { world: { name: "エルディア" }, inventions: [{ world_day: "2026-12-20", kind: "companion", title: evil, summary: "手なずけた魔物を連れて冒険できる。", players: 1 }] },
      }),
    };
    const env = { WORLD: { idFromName: () => "id", get: () => stub }, WORLD_INSTANCE: "dev" } as any;
    const res = await appHandler.fetch(new Request("https://example.test/inventions"), env);
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain("エルディアの発明史");
    expect(html).toContain("ある冒険者が望んだ");
    expect(html).not.toContain(evil);
    expect(html).toContain("&lt;script&gt;");
    const empty = { WORLD: { idFromName: () => "id", get: () => ({ publicInventions: async () => ({ ok: true, result: { world: { name: "エルディア" }, inventions: [] } }) }) }, WORLD_INSTANCE: "dev" } as any;
    expect(await (await appHandler.fetch(new Request("https://example.test/inventions"), empty)).text()).toContain("まだありません");
  });
});
