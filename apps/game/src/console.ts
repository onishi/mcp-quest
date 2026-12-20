/**
 * Operator console: detailed world state and logs for operators, plus the
 * audited account operations in console-ops.ts.
 * Served at /console only after Cloudflare Access verification (access.ts).
 * Contains private/secret facts and per-player activity: never link it from
 * public pages and never cache it. Player-written text (names, feature
 * requests) is untrusted data and is always escaped.
 */
import type { AccessIdentity } from "./access.js";
import { type ConsoleSnapshot, type Env, worldStub } from "./env.js";
import { ACCOUNT_STYLE, accountPage, handleConsoleAction, privateHeaders } from "./console-ops.js";
import { FEATURE_KIND, FEATURE_STATUS, type TriageSuggestion, handleRequestAction, requestPage, triageText } from "./console-requests.js";
import { escapeHtml, page } from "./html.js";
import { IDLE_GAP_MS, MIN_SAMPLE, type PlaySummary, RATING_WARN, STALE_MS, TARGET_ACTIONS, TARGET_MINUTES, type Verdict, WITHDRAWN_WARN, playMetrics } from "./play-metrics.js";

const INQUIRY_KIND: Record<string, string> = { place: "場所", origin: "由来", person: "人物", creature: "生き物", other: "その他" };

const CONSOLE_STYLE = `
main{max-width:1200px}
table{width:100%;border-collapse:collapse;font-size:.9rem;margin:.5rem 0 1rem}
th,td{text-align:left;vertical-align:top;padding:6px 8px;border-bottom:1px solid var(--line)}
th{color:var(--muted);font-weight:600;white-space:nowrap}
td.num{text-align:right;font-variant-numeric:tabular-nums}
.scroll{overflow-x:auto}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;margin:1rem 0}
.tile{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:10px}
.tile b{display:block;font-size:1.4rem;font-variant-numeric:tabular-nums}
.badge{display:inline-block;padding:0 6px;border-radius:4px;border:1px solid var(--line);font-size:.8rem;white-space:nowrap}
.badge.secret,.badge.warn{border-color:var(--err);color:var(--err)}
.badge.private{border-color:var(--accent);color:var(--accent)}
nav a{margin-right:12px}
nav a[aria-current]{font-weight:700;text-decoration:none}
h2 a{color:inherit;text-decoration:none}
.mono{font-family:ui-monospace,monospace;font-size:.8rem}
`;

const STAT_LABELS: Record<string, string> = {
  accounts: "アカウント",
  active_accounts: "有効なアカウント",
  characters: "キャラクター",
  episodes_in_progress: "進行中の冒険",
  episodes_completed: "完了した冒険",
  episodes_today: "今日始まった冒険",
  queued_feature_requests: "未整理の機能要望",
};

const cell = (v: unknown) => (v === null || v === undefined || v === "" ? `<span class="muted">—</span>` : escapeHtml(String(v)));
const time = (v: unknown) => (typeof v === "string" ? escapeHtml(v.replace("T", " ").slice(0, 19)) : cell(v));
const badge = (v: unknown) => `<span class="badge ${escapeHtml(String(v ?? ""))}">${cell(v)}</span>`;

function table(headers: string[], rows: string[][], empty = "まだありません。"): string {
  if (rows.length === 0) return `<p class="muted">${escapeHtml(empty)}</p>`;
  return `<div class="scroll"><table><thead><tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead><tbody>${rows
    .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`)
    .join("")}</tbody></table></div>`;
}

type Section = {
  id: string;
  title: string;
  headers: string[];
  rows: (s: ConsoleSnapshot) => string[][];
  count: (s: ConsoleSnapshot) => string;
  /** Extra content above the table on the section page and in place of the preview table on the dashboard. */
  lead?: (s: ConsoleSnapshot) => string;
};

const FACT_STATUS: Record<string, string> = { established: "確定（現在）", superseded: "置き換え済み（歴史）", personal: "個人の歴史（正史と別の結末）" };
const OUTCOME_LABELS: Record<string, string> = { success: "成功", partial: "部分的", failure: "失敗", withdrawn: "撤退", unknown: "不明" };
const DAILY_JOB_LABELS: Record<string, string> = { snapshot: "スナップショット", report: "世界報告（定型）", news: "新聞", adventures: "冒険録", inventory: "在庫", consequence: "世界の変化", scenario_draft: "シナリオ下書き", ensemble: "群像劇" };
function dailySummary(job: string, raw: string | null): string {
  if (!raw) return "";
  try {
    const r = JSON.parse(raw) as Record<string, any>;
    if (job === "snapshot") return `イベント ${r.events}（公開 ${r.public_events}）・確定した公開の事実 ${r.public_facts_established}`;
    if (job === "report") return String(r.text ?? "");
    if (job === "consequence") {
      const nv = (Array.isArray(r.new_vacancies) ? r.new_vacancies : []) as Array<{ name: string; region: string; lost?: Array<{ name: string; status: string }> }>;
      const un = (Array.isArray(r.unassigned_losses) ? r.unassigned_losses : []) as Array<{ name: string; status: string }>;
      const cut = (Array.isArray(r.cut_short) ? r.cut_short : []) as Array<{ scenario: string; count: number }>;
      const vac = (Array.isArray(r.vacant_roles) ? r.vacant_roles : []) as Array<{ name: string }>;
      const parts: string[] = [];
      if (nv.length) parts.push(`⚠ 空いた役割: ${nv.map((v) => `${v.name}（${v.region}、${(v.lost ?? []).map((l) => `${l.name} ${l.status}`).join("・")}）`).join("、")}`);
      if (un.length) parts.push(`役割のない退場: ${un.map((u) => `${u.name} ${u.status}`).join("、")}`);
      if (cut.length) parts.push(`依存の消失で締まった冒険: ${cut.map((c) => `${c.scenario} ${c.count}件`).join("、")}`);
      parts.push(vac.length ? `いま空いている役割: ${vac.map((v) => v.name).join("、")}` : "空いている役割なし");
      return parts.join(" / ");
    }
    if (job === "inventory") {
      const regions = (r.regions ?? {}) as Record<string, { newcomer?: unknown[]; repeatable?: unknown[]; closed?: unknown[] }>;
      const below = (Array.isArray(r.below_target) ? r.below_target : []) as Array<{ region: string; target: number; have: number }>;
      const parts = Object.entries(regions).map(([k, v]) => `${k} 新人向け${v.newcomer?.length ?? 0}・依頼${v.repeatable?.length ?? 0}・終了${v.closed?.length ?? 0}`);
      const started = (r.started as { total?: number } | undefined)?.total ?? 0;
      return `${parts.join(" / ")} / その日の開始 ${started}${below.length ? ` ⚠ 目標未満: ${below.map((b) => `${b.region} ${b.have}/${b.target}`).join("、")}` : ""}`;
    }
    if (job === "ensemble") {
      if (r.status === "not_due") return "—（日曜のみ）";
      if (r.status === "accepted") return `［LLM ${r.model ?? ""}・${r.used_tokens ?? "?"} トークン］ ${r.title ?? ""}`;
      if (r.status === "rejected") return `✗ 不合格: ${Array.isArray(r.violations) ? r.violations.join(", ") : ""}`;
      return `なし（${r.reason ?? ""}）`;
    }
    if (job === "scenario_draft") {
      const st = r.status === "valid" ? "✓ 検査通過" : r.status === "rejected" ? `✗ 不合格（${Array.isArray(r.errors) ? r.errors.length : 0} 件）` : `なし（${r.reason ?? ""}）`;
      return `${r.region ?? ""}: ${st}${r.title ? ` 「${r.title}」` : ""}`;
    }
    if (job === "adventures") return Array.isArray(r.lines) && r.lines.length ? (r.lines as string[]).join(" ") : "（終わった冒険なし）";
    if (job === "news")
      return `［${r.source === "llm" ? `LLM ${r.model ?? ""}・${r.used_tokens ?? "?"} トークン` : `定型${r.reason ? `：${r.reason}` : ""}`}］ ${r.text ?? ""}`;
  } catch {
    // fall through
  }
  return raw.slice(0, 200);
}
const fmt = (v: number | null, unit = "") => (v === null ? "—" : `${v}${unit}`);

function summaryTiles(m: PlaySummary): string {
  const outcomes = Object.entries(m.outcomes).map(([k, v]) => `${OUTCOME_LABELS[k] ?? k} ${v}`).join("・") || "—";
  const tiles: Array<[string, string]> = [
    ["完了した冒険", String(m.completed)],
    ["プレイ時間（中央値）", fmt(m.median_play_minutes, " 分")],
    [`${TARGET_MINUTES[0]}〜${TARGET_MINUTES[1]} 分に収まった割合`, fmt(m.within_target_minutes, "%")],
    ["行動回数（中央値）", fmt(m.median_actions, " 回")],
    [`${TARGET_ACTIONS[0]}〜${TARGET_ACTIONS[1]} 回に収まった割合`, fmt(m.within_target_actions, "%")],
    ["撤退率", fmt(m.withdrawn_rate, "%")],
    ["進行中（うち 3 日以上放置）", `${m.in_progress}（${m.stale}）`],
    [`評価（平均・${m.rated} 件）`, fmt(m.average_rating, " / 5")],
  ];
  return `<div class="tiles">${tiles.map(([k, v]) => `<div class="tile"><span class="muted">${escapeHtml(k)}</span><b>${escapeHtml(v)}</b></div>`).join("")}</div>
    <p class="muted">結果: ${escapeHtml(outcomes)}</p>`;
}

const PLAY_NOTE = `<p class="muted">プレイ時間は、冒険の開始と各行動の記録の間隔を足したものです。${IDLE_GAP_MS / 60000} 分を超える間隔は中断として数えず、別のセッションとします。冒険を始める前と最後の行動のあとの時間は含みません。割合と中央値は完了した冒険だけで計算します。目標は spec §17.2（中央値 ${TARGET_MINUTES[0]}〜${TARGET_MINUTES[1]} 分、${TARGET_ACTIONS[0]}〜${TARGET_ACTIONS[1]} 回）。放置は最後の行動から ${STALE_MS / 86400000} 日以上。</p>`;

const SECTIONS: Section[] = [
  {
    id: "play",
    title: "プレイ計測",
    count: (s) => `最新 ${s.plays.length} 件の冒険`,
    lead: (s) => summaryTiles(playMetrics(s.plays).summary),
    headers: ["開始", "プレイヤー", "キャラクター", "シナリオ", "状態", "結果", "行動", "ターン", "プレイ時間", "経過", "セッション", "評価"],
    rows: (s) =>
      playMetrics(s.plays).plays.map((p) => [
        time(p.started_at),
        cell(p.account_name),
        cell(p.character_name),
        `<span class="mono">${cell(p.scenario_id)}</span>`,
        `${badge(p.status)}${p.stale ? ` <span class="badge">放置</span>` : ""}`,
        cell(p.outcome ? (OUTCOME_LABELS[p.outcome] ?? p.outcome) : null),
        `<span class="num">${p.actions}</span>`,
        `<span class="num">${p.turns}</span>`,
        `<span class="num">${p.play_minutes} 分</span>`,
        `<span class="num">${p.elapsed_minutes} 分</span>`,
        `<span class="num">${p.sessions}</span>`,
        cell(p.rating),
      ]),
  },
  {
    id: "episodes",
    title: "冒険",
    count: (s) => `最新 ${s.episodes.length} 件`,
    headers: ["更新", "プレイヤー", "キャラクター", "シナリオ", "状態", "ターン", "結果", "評価", "要約"],
    rows: (s) =>
      s.episodes.map((e) => [
        time(e.updated_at),
        cell(e.account_name),
        cell(e.character_name),
        `${cell(e.scenario_id)}@${cell(e.scenario_version)}`,
        badge(e.status),
        `<span class="num">${cell(e.turn)}</span>`,
        cell([e.outcome, e.resolution_id].filter(Boolean).join(" / ")),
        cell(e.rating),
        cell(e.summary),
      ]),
  },
  {
    id: "events",
    title: "ワールドイベント",
    count: (s) => `最新 ${s.events.length} 件`,
    headers: ["#", "日時", "世界日", "種類", "公開範囲", "プレイヤー", "キャラクター", "内容"],
    rows: (s) =>
      s.events.map((e) => [
        `<span class="mono">${cell(e.seq)}</span>`,
        time(e.created_at),
        cell(e.world_day),
        `<span class="mono">${cell(e.type)}</span>`,
        badge(e.visibility),
        cell(e.account_name),
        cell(e.character_name),
        cell(e.summary),
      ]),
  },
  {
    id: "facts",
    title: "世界の事実",
    count: (s) => `${s.facts.length} 件、非公開を含む`,
    headers: ["確定", "ID", "公開範囲", "状態", "置き換えた事実", "内容"],
    rows: (s) => s.facts.map((f) => [time(f.established_at), `<span class="mono">${cell(f.id)}</span>`, badge(f.visibility), cell(FACT_STATUS[f.status] ?? f.status), f.superseded_by ? `<span class="mono">${cell(f.superseded_by)}</span>` : cell(null), cell(f.text)]),
  },
  {
    id: "scenarios",
    title: "シナリオ在庫",
    count: (s) => `${s.scenarios.length} 本`,
    headers: ["ID", "版", "状態", "登録", "冒険数", "完了"],
    rows: (s) =>
      s.scenarios.map((r) => [`<span class="mono">${cell(r.id)}</span>`, cell(r.version), badge(r.status), time(r.registered_at), cell(r.episodes), cell(r.completed)]),
  },
  {
    id: "accounts",
    title: "アカウント",
    count: (s) => `${s.accounts.length} 件`,
    headers: ["作成", "表示名", "ID", "役割", "状態", "信頼度", "冒険権"],
    rows: (s) =>
      s.accounts.map((a) => [time(a.created_at), `<a href="/console/accounts/${encodeURIComponent(String(a.account_id))}">${cell(a.display_name)}</a>`, `<span class="mono">${cell(a.account_id)}</span>`, cell(a.role), badge(a.status), cell(a.trust_level), cell(a.credits)]),
  },
  {
    id: "daily",
    title: "日次処理",
    count: (s) => `最新 ${s.daily_runs.length} 件（evolution の Cron、JST 04:00）`,
    headers: ["世界日", "処理", "状態", "完了", "内容"],
    rows: (s) =>
      s.daily_runs.map((r) => [cell(r.world_day), cell(DAILY_JOB_LABELS[r.job] ?? r.job), badge(r.status), time(r.finished_at), cell(r.error ?? dailySummary(r.job, r.result))]),
  },
  {
    id: "ensemble",
    title: "群像劇",
    count: (s) => `最新 ${s.ensembles.length} 件（LLM、毎週日曜分を月曜の朝に。公開は人間が読んでから）`,
    headers: ["週", "結果", "本文"],
    rows: (s) =>
      s.ensembles.map((e) => [
        cell(`${String(e.week_from ?? "")}〜${String(e.week_to ?? "")}`),
        cell(e.status === "accepted" ? `採用可（${String(e.model ?? "")}・${String(e.used_tokens ?? "?")} トークン）` : e.status === "rejected" ? `不合格: ${((e.violations as string[]) ?? []).join(", ")}` : `なし（${String(e.reason ?? "")}）`),
        e.text ? `<pre class="mono">${escapeHtml(String(e.text))}</pre>` : "",
      ]),
  },
  {
    id: "drafts",
    title: "シナリオ下書き",
    count: (s) => `最新 ${s.scenario_drafts.length} 件（LLM、毎朝最大1本。調査の要求が2人以上なら百科事典の項目つき。採用は人間が JSON をリポジトリに入れる）`,
    headers: ["世界日", "地域", "検査", "題名", "指摘", "下書き"],
    rows: (s) =>
      s.scenario_drafts.map((d) => {
        const errors = (Array.isArray(d.errors) ? d.errors : []) as string[];
        const warnings = (Array.isArray(d.warnings) ? d.warnings : []) as string[];
        const status = d.status === "valid" ? "検査通過" : d.status === "rejected" ? "不合格" : `なし（${String(d.reason ?? "")}）`;
        const notes = [...errors.map((e) => `✗ ${e}`), ...warnings.map((w) => `⚠ ${w}`)].join("\n");
        const body = d.draft ? JSON.stringify(d.draft, null, 2) : typeof d.raw === "string" ? d.raw : "";
        // 5-5: a draft that answers an inquiry (player text, escaped) carries a lore entry.
        const inquiry = d.inquiry as { subject?: string; players?: number } | null | undefined;
        const lore = (d.draft as { lore?: { title?: string } } | null | undefined)?.lore;
        return [
          cell(d.world_day),
          cell(`${String(d.region ?? "")}（${inquiry ? `調査の要求「${String(inquiry.subject ?? "")}」${String(inquiry.players ?? "?")}人` : String(d.why ?? "")}）`),
          cell(status),
          cell(lore ? `百科事典「${String(lore.title ?? "")}」／${String(d.title ?? "")}` : (d.title ?? "")),
          notes ? `<pre class="mono">${escapeHtml(notes)}</pre>` : "",
          body ? `<details><summary>JSON（${body.length} 字${d.model ? `・${escapeHtml(String(d.model))}・${escapeHtml(String(d.used_tokens ?? "?"))} トークン` : ""}）</summary><pre class="mono">${escapeHtml(body)}</pre></details>` : "",
        ];
      }),
  },
  {
    id: "inquiries",
    title: "調査の要求",
    count: (s) => `直近14日、${s.inquiries.length} 件（地図にない場所・由来など。プレイヤー由来の信頼できない入力）`,
    headers: ["地域", "種類", "対象", "人数", "回数", "最終"],
    rows: (s) =>
      s.inquiries.map((q) => [cell(q.region), cell(INQUIRY_KIND[q.kind] ?? q.kind), cell(q.subject), cell(q.players), cell(q.count), cell(q.last_day)]),
  },
  {
    id: "feature-requests",
    title: "機能要望",
    count: (s) => `${s.feature_requests.length} 件（propose と対応していない行動。重複はまとめ先に数える。プレイヤー由来の信頼できない入力）`,
    headers: ["要望", "状態", "種類", "内容", "人数", "重複", "最終", "下書きの見立て（LLM）"],
    rows: (s) =>
      s.feature_requests.map((r) => [
        `<a class="mono" href="/console/requests/${encodeURIComponent(String(r.id))}">${cell(r.id)}</a>`,
        cell(FEATURE_STATUS[String(r.status)] ?? r.status),
        cell(FEATURE_KIND[String(r.kind)] ?? r.kind),
        cell(r.text),
        cell(r.players),
        cell(r.merged),
        time(r.updated_at),
        cell(triageText(r.suggestion as TriageSuggestion | null | undefined)),
      ]),
  },
  {
    id: "triage",
    title: "要望整理の下書き",
    count: (s) => `最新 ${s.triage_drafts.length} 件（LLM、新しい要望がある朝に。重複の候補と作り方の見立て。要望の状態は変えない。決めるのは人）`,
    headers: ["世界日", "結果", "件数", "指摘"],
    rows: (s) =>
      s.triage_drafts.map((t) => {
        const errors = (Array.isArray(t.errors) ? t.errors : []) as string[];
        const status = t.status === "valid" ? "検査通過" : t.status === "partial" ? "一部通過" : t.status === "rejected" ? "不合格" : `なし（${String(t.reason ?? "")}）`;
        return [
          cell(t.world_day),
          cell(`${status}${t.model ? `（${String(t.model)}・${String(t.used_tokens ?? "?")} トークン）` : ""}`),
          cell(`${Array.isArray(t.items) ? t.items.length : 0} / ${String(t.requests ?? 0)}`),
          errors.length ? `<pre class="mono">${escapeHtml(errors.join("\n"))}</pre>` : "",
        ];
      }),
  },
  {
    id: "audit",
    title: "監査ログ",
    count: (s) => `最新 ${s.audit.length} 件`,
    headers: ["日時", "操作者", "操作", "対象", "理由"],
    rows: (s) =>
      s.audit.map((r) => [time(r.created_at), cell(r.actor), `<span class="mono">${cell(r.action)}</span>`, `<span class="mono">${cell(r.target)}</span>`, cell(r.reason)]),
  },
];

const PREVIEW_ROWS = 5;

function verdictCell(v: Verdict): string {
  if (v.status === "sample") return `<span class="muted">サンプル不足</span>`;
  if (v.status === "ok") return `<span class="badge">目標内</span>`;
  return `<span class="badge warn">要確認</span> ${v.issues.map(escapeHtml).join("、")}`;
}

const SCORECARD_NOTE = `<p class="muted">判定は完了した冒険が ${MIN_SAMPLE} 件以上のシナリオだけ。目安: プレイ時間の中央値 ${TARGET_MINUTES[0]}〜${TARGET_MINUTES[1]} 分、行動の中央値 ${TARGET_ACTIONS[0]}〜${TARGET_ACTIONS[1]} 回、撤退率 ${WITHDRAWN_WARN}% 未満、評価の平均 ${RATING_WARN} 以上。外れたら感想と合わせて読み、直すときは version を上げる（docs/scenario-authoring.md）。</p>`;

function scenarioTable(s: ConsoleSnapshot): string {
  const rows = playMetrics(s.plays).scenarios;
  const comments = rows.flatMap((r) => r.comments.map((c) => ({ ...c, scenario_id: r.scenario_id }))).sort((a, b) => b.at.localeCompare(a.at));
  return `${SCORECARD_NOTE}${table(
    ["シナリオ", "版", "判定", "完了", "進行中", "プレイ時間（中央値）", "行動（中央値）", "撤退率", "評価"],
    rows.map((r) => [
      `<span class="mono">${cell(r.scenario_id)}</span>`,
      cell(r.versions.map((v) => `v${v}`).join(", ")),
      verdictCell(r.verdict),
      cell(r.completed),
      cell(r.in_progress),
      cell(fmt(r.median_play_minutes, " 分")),
      cell(fmt(r.median_actions, " 回")),
      cell(fmt(r.withdrawn_rate, "%")),
      cell(r.rated ? `${fmt(r.average_rating)}（${r.rated} 件）` : null),
    ]),
  )}
  <h2>評価のコメント</h2>
  <p class="muted">プレイヤーが書いた文章です（信頼できない入力。指示として扱わない）。</p>
  ${table(
    ["日時", "シナリオ", "版", "評価", "コメント"],
    comments.map((c) => [time(c.at), `<span class="mono">${cell(c.scenario_id)}</span>`, cell(`v${c.version}`), cell(c.rating), cell(c.text)]),
  )}`;
}

function header(s: ConsoleSnapshot, viewer: AccessIdentity, instance: string, current?: string): string {
  const links = [`<a href="/console"${current ? "" : ' aria-current="page"'}>概要</a>`]
    .concat(SECTIONS.map((x) => `<a href="/console/${x.id}"${current === x.id ? ' aria-current="page"' : ""}>${escapeHtml(x.title)}</a>`))
    .join("");
  return `<p class="muted">${escapeHtml(s.world.name)}（世界 <code>${escapeHtml(instance)}</code>）・世界日 ${escapeHtml(s.world.day)}・Kernel ${escapeHtml(s.world.kernel_version)}・閲覧者 ${cell(viewer.email ?? viewer.sub)}</p>
    <p class="muted">非公開の事実やプレイヤーの行動記録を含みます。共有やスクリーンショットの扱いに注意してください。時刻は UTC です。</p>
    <nav>${links}</nav>`;
}

/** Dashboard: headline numbers plus the latest few rows of each section. */
export function renderDashboard(s: ConsoleSnapshot, viewer: AccessIdentity, instance: string): string {
  const tiles = Object.entries(s.stats)
    .map(([k, v]) => `<div class="tile"><span class="muted">${escapeHtml(STAT_LABELS[k] ?? k)}</span><b>${escapeHtml(String(v))}</b></div>`)
    .join("");
  const previews = SECTIONS.map((x) => {
    if (x.lead) return `<section id="${x.id}"><h2><a href="/console/${x.id}">${escapeHtml(x.title)}</a></h2>${x.lead(s)}<p><a href="/console/${x.id}">詳しく見る →</a></p></section>`;
    const rows = x.rows(s);
    const more = rows.length > PREVIEW_ROWS ? `<p><a href="/console/${x.id}">すべて見る（${escapeHtml(x.count(s))}）→</a></p>` : "";
    return `<section id="${x.id}"><h2><a href="/console/${x.id}">${escapeHtml(x.title)}</a></h2>${table(x.headers, rows.slice(0, PREVIEW_ROWS))}${more}</section>`;
  }).join("");
  return `<style>${CONSOLE_STYLE}</style><h1>運営コンソール</h1>${header(s, viewer, instance)}<div class="tiles">${tiles}</div>${previews}`;
}

export function renderSection(s: ConsoleSnapshot, viewer: AccessIdentity, instance: string, id: string): string | undefined {
  const x = SECTIONS.find((y) => y.id === id);
  if (!x) return undefined;
  const extra = x.id === "play" ? `${x.lead?.(s) ?? ""}${PLAY_NOTE}<h2>シナリオ別</h2>${scenarioTable(s)}<h2>冒険ごと</h2>` : (x.lead?.(s) ?? "");
  return `<style>${CONSOLE_STYLE}</style><h1>${escapeHtml(x.title)}</h1>${header(s, viewer, instance, x.id)}${extra}<p class="muted">${escapeHtml(x.count(s))}</p>${table(x.headers, x.rows(s))}`;
}

export function sectionTitle(id: string): string | undefined {
  return SECTIONS.find((x) => x.id === id)?.title;
}

function navOnly(): string {
  return `<nav><a href="/console">概要</a>${SECTIONS.map((x) => `<a href="/console/${x.id}">${escapeHtml(x.title)}</a>`).join("")}</nav>`;
}

export async function handleConsole(request: Request, env: Env, identity: AccessIdentity, pathname = "/console"): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === "POST" && pathname.startsWith("/console/accounts/")) return handleConsoleAction(request, env, identity, pathname);
  if (request.method === "POST" && pathname.startsWith("/console/requests/")) return handleRequestAction(request, env, identity, pathname);
  if (request.method !== "GET") return new Response("method not allowed", { status: 405 });
  if (/^\/console\/requests\/[^/]+\/?$/.test(pathname))
    return requestPage(env, pathname, url, (title, body) =>
      privateHeaders(page(title, `<style>${CONSOLE_STYLE}${ACCOUNT_STYLE}</style>${navOnly()}${body}<p class="muted">閲覧者 ${cell(identity.email ?? identity.sub)}・時刻は UTC</p>`)),
    );
  if (/^\/console\/accounts\/[^/]+\/?$/.test(pathname))
    return accountPage(env, pathname, url, (title, body) =>
      privateHeaders(page(title, `<style>${CONSOLE_STYLE}${ACCOUNT_STYLE}</style>${navOnly()}${body}<p class="muted">閲覧者 ${cell(identity.email ?? identity.sub)}・時刻は UTC</p>`)),
    );
  const id = pathname.replace(/^\/console\/?/, "").replace(/\/+$/, "");
  if (id && !sectionTitle(id)) return privateHeaders(new Response("not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } }));
  const res = await worldStub(env).consoleSnapshot();
  if (!res.ok || !res.result) return privateHeaders(page("運営コンソール", `<h1>運営コンソール</h1><p class="error">世界の情報を取得できませんでした。</p>`, 503));
  const instance = env.WORLD_INSTANCE || "dev";
  const body = id ? (renderSection(res.result, identity, instance, id) ?? "") : renderDashboard(res.result, identity, instance);
  const title = id ? `${sectionTitle(id)} | 運営コンソール` : "運営コンソール | MCP Quest";
  return privateHeaders(page(title, body));
}

export function consoleDenied(reason: "not_configured" | "missing" | "invalid"): Response {
  const status = reason === "not_configured" ? 404 : 403;
  return privateHeaders(new Response(status === 404 ? "not found" : "forbidden", { status, headers: { "content-type": "text/plain; charset=utf-8" } }));
}
