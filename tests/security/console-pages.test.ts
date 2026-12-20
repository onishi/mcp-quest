import { describe, expect, it } from "vitest";
import { renderDashboard, renderSection, sectionTitle } from "../../apps/game/src/console.js";
import type { ConsoleSnapshot } from "../../apps/game/src/env.js";

const evil = `<script>alert(1)</script>`;
const episodes = Array.from({ length: 8 }, (_, i) => ({ updated_at: `2026-12-0${i + 1}T00:00:00Z`, account_name: i === 0 ? evil : `p${i}`, scenario_id: "goblin_village", status: "completed", summary: `ep-${i}` }));
const snap: ConsoleSnapshot = {
  world: { id: "w", name: "エルディア", day: "1", kernel_version: "0" },
  stats: { accounts: 2, episodes_completed: 8 },
  scenarios: [],
  facts: [{ id: "f1", text: evil, status: "established", visibility: "secret", established_at: "2026-12-01T00:00:00Z" }],
  episodes,
  events: [],
  accounts: [],
  feature_requests: [],
  inquiries: [{ region: "riefen", kind: "place", subject: "<b>北の山脈</b>の向こう", count: 3, players: 2, last_day: "2026-12-11" }],
  triage_drafts: [],
  ensembles: [{ week_from: "2026-12-07", week_to: "2026-12-13", status: "accepted", text: "<script>x</script>" }],
  scenario_drafts: [{ world_day: "2026-12-12", status: "rejected", region: "weide", why: "fewest", title: "<b>x</b>", errors: ["nodes: <script>"], warnings: [], draft: { facts: [], scenario: { hook: "<img>" } } }],
  daily_runs: [
    { run_id: "w:2026-12-09:consequence", world_day: "2026-12-09", job: "consequence", status: "completed", finished_at: "2026-12-09T19:00:04Z", error: null,
      result: JSON.stringify({ new_vacancies: [{ name: "村の薬師", region: "riefen", lost: [{ name: evil, status: "missing" }] }], unassigned_losses: [], cut_short: [{ scenario: "missing_herbalist", count: 2 }], vacant_roles: [{ name: "村の薬師" }] }) },
    { run_id: "w:2026-12-09:inventory", world_day: "2026-12-09", job: "inventory", status: "completed", finished_at: "2026-12-09T19:00:03Z", error: null,
      result: JSON.stringify({ regions: { riefen: { newcomer: ["a", "b"], repeatable: ["c"], closed: [evil] } }, below_target: [{ region: "riefen", target: 3, have: 2 }], started: { total: 4 } }) },
    { run_id: "w:2026-12-09:news", world_day: "2026-12-09", job: "news", status: "completed", finished_at: "2026-12-09T19:00:02Z", error: null,
      result: JSON.stringify({ source: "llm", model: "gemini-3.8-flash", used_tokens: 321, text: `街道に静けさ戻る${evil}` }) },
    { run_id: "w:2026-12-09:report", world_day: "2026-12-09", job: "report", status: "completed", finished_at: "2026-12-09T19:00:01Z", error: null,
      result: JSON.stringify({ text: "・ヴァイデへの街道が開いた。", quiet: false }) },
    { run_id: "w:2026-12-09:snapshot", world_day: "2026-12-09", job: "snapshot", status: "completed", finished_at: "2026-12-09T19:00:00Z", error: evil,
      result: JSON.stringify({ events: 5, public_events: 2, public_facts_established: 1 }) },
  ],
  audit: [],
  plays: [
    { episode_id: "e1", scenario_id: "goblin_village", scenario_version: 2, status: "completed", outcome: "success", turn: 3, started_at: "2026-12-01T00:00:00Z",
      completed_at: "2026-12-01T00:20:00Z", account_name: evil, character_name: "c", rating: 4, rating_comment: evil,
      action_times: ["2026-12-01T00:05:00Z", "2026-12-01T00:12:00Z", "2026-12-01T00:20:00Z"] },
  ],
};
const viewer = { sub: "u", email: "ops@example.com" };

describe("operator console pages", () => {
  it("the daily section shows each run with its summary, escaping errors", () => {
    const html = renderSection(snap, viewer, "dev", "daily") ?? "";
    expect(sectionTitle("daily")).toBe("日次処理");
    expect(html).toContain("世界報告（定型）");
    expect(html).toContain("・ヴァイデへの街道が開いた。");
    expect(html).toContain("LLM gemini-3.8-flash・321 トークン");
    expect(html).toContain("⚠ 空いた役割: 村の薬師（riefen、&lt;script&gt;");
    expect(html).toContain("依存の消失で締まった冒険: missing_herbalist 2件 / いま空いている役割: 村の薬師");
    expect(html).toContain("riefen 新人向け2・依頼1・終了1 / その日の開始 4 ⚠ 目標未満: riefen 2/3");
    expect(html).not.toContain(evil);
  });

  it("dashboard shows stats and only the latest rows of each section, linking to the full page", () => {
    const html = renderDashboard(snap, viewer, "dev");
    expect(html).toContain("完了した冒険");
    expect(html).toContain("ep-4");
    expect(html).not.toContain("ep-5");
    expect(html).toContain(`href="/console/episodes"`);
    expect(html).toContain("すべて見る");
    expect(html).not.toContain(evil);
  });

  it("section pages list every row and escape player text", () => {
    const html = renderSection(snap, viewer, "dev", "episodes") ?? "";
    expect(html).toContain("ep-7");
    expect(html).not.toContain(evil);
    expect(html).toContain("&lt;script&gt;");
    expect(renderSection(snap, viewer, "dev", "facts")).not.toContain(evil);
  });

  it("play metrics page shows the summary, per-scenario and per-adventure numbers", () => {
    const html = renderSection(snap, viewer, "dev", "play") ?? "";
    expect(html).toContain("プレイ時間（中央値）");
    expect(html).toContain("20 分");
    expect(html).toContain("シナリオ別");
    expect(html).toContain("サンプル不足");
    expect(html).toContain("評価のコメント");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain(evil);
    const dash = renderDashboard(snap, viewer, "dev");
    expect(dash).toContain(`href="/console/play"`);
    expect(dash).toContain("完了した冒険");
  });

  it("the inquiries section groups what players wanted to know, escaped (phase 5, 5-4)", () => {
    const html = renderSection(snap, viewer, "dev", "inquiries") ?? "";
    expect(sectionTitle("inquiries")).toBe("調査の要求");
    expect(html).toContain("&lt;b&gt;北の山脈&lt;/b&gt;の向こう");
    expect(html).not.toContain("<b>北の山脈</b>");
    expect(html).toContain("<td>場所</td>");
  });

  it("unknown sections are not pages", () => {
    expect(renderSection(snap, viewer, "dev", "nope")).toBeUndefined();
    expect(sectionTitle("../admin")).toBeUndefined();
    expect(sectionTitle("audit")).toBe("監査ログ");
  });
});
