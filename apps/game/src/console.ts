/**
 * Operator console (read-only): detailed world state and logs for operators.
 * Served at /console only after Cloudflare Access verification (access.ts).
 * Contains private/secret facts and per-player activity: never link it from
 * public pages and never cache it. Player-written text (names, feature
 * requests) is untrusted data and is always escaped.
 */
import type { AccessIdentity } from "./access.js";
import { type ConsoleSnapshot, type Env, worldStub } from "./env.js";
import { escapeHtml, page } from "./html.js";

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
.badge.secret{border-color:var(--err);color:var(--err)}
.badge.private{border-color:var(--accent);color:var(--accent)}
nav a{margin-right:12px}
.mono{font-family:ui-monospace,monospace;font-size:.8rem}
`;

const STAT_LABELS: Record<string, string> = {
  accounts: "アカウント",
  active_accounts: "有効なアカウント",
  characters: "キャラクター",
  episodes_in_progress: "進行中の冒険",
  episodes_completed: "完了した冒険",
  episodes_today: "今日始まった冒険",
  queued_feature_requests: "未処理の機能要望",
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

export function renderConsole(s: ConsoleSnapshot, viewer: AccessIdentity, instance: string): string {
  const tiles = Object.entries(s.stats)
    .map(([k, v]) => `<div class="tile"><span class="muted">${escapeHtml(STAT_LABELS[k] ?? k)}</span><b>${escapeHtml(String(v))}</b></div>`)
    .join("");
  const sections: Array<[string, string, string]> = [
    [
      "episodes",
      `冒険（最新 ${s.episodes.length} 件）`,
      table(
        ["更新", "プレイヤー", "キャラクター", "シナリオ", "状態", "ターン", "結果", "評価", "要約"],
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
      ),
    ],
    [
      "events",
      `ワールドイベント（最新 ${s.events.length} 件）`,
      table(
        ["#", "日時", "世界日", "種類", "公開範囲", "プレイヤー", "キャラクター", "内容"],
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
      ),
    ],
    [
      "facts",
      `世界の事実（${s.facts.length} 件、非公開を含む）`,
      table(
        ["確定", "ID", "公開範囲", "状態", "内容"],
        s.facts.map((f) => [time(f.established_at), `<span class="mono">${cell(f.id)}</span>`, badge(f.visibility), cell(f.status), cell(f.text)]),
      ),
    ],
    [
      "scenarios",
      "シナリオ在庫",
      table(
        ["ID", "版", "状態", "登録", "冒険数", "完了"],
        s.scenarios.map((r) => [`<span class="mono">${cell(r.id)}</span>`, cell(r.version), badge(r.status), time(r.registered_at), cell(r.episodes), cell(r.completed)]),
      ),
    ],
    [
      "accounts",
      `アカウント（${s.accounts.length} 件）`,
      table(
        ["作成", "表示名", "ID", "役割", "状態", "信頼度", "冒険権"],
        s.accounts.map((a) => [time(a.created_at), cell(a.display_name), `<span class="mono">${cell(a.account_id)}</span>`, cell(a.role), badge(a.status), cell(a.trust_level), cell(a.credits)]),
      ),
    ],
    [
      "feature-requests",
      "機能要望（プレイヤー由来の信頼できない入力）",
      table(
        ["日時", "世界日", "状態", "内容"],
        s.feature_requests.map((r) => [time(r.created_at), cell(r.world_day), badge(r.status), `<span class="mono">${cell(r.structured_intent)}</span>`]),
      ),
    ],
    [
      "audit",
      "監査ログ（最新 30 件）",
      table(
        ["日時", "操作者", "操作", "対象", "理由"],
        s.audit.map((r) => [time(r.created_at), cell(r.actor), `<span class="mono">${cell(r.action)}</span>`, `<span class="mono">${cell(r.target)}</span>`, cell(r.reason)]),
      ),
    ],
  ];
  return `<style>${CONSOLE_STYLE}</style>
    <h1>運営コンソール</h1>
    <p class="muted">${escapeHtml(s.world.name)}（世界 <code>${escapeHtml(instance)}</code>）・世界日 ${escapeHtml(s.world.day)}・Kernel ${escapeHtml(s.world.kernel_version)}・閲覧者 ${cell(viewer.email ?? viewer.sub)}</p>
    <p class="muted">非公開の事実やプレイヤーの行動記録を含みます。共有やスクリーンショットの扱いに注意してください。時刻は UTC です。</p>
    <nav>${sections.map(([id, title]) => `<a href="#${id}">${escapeHtml(title.replace(/（.*$/, ""))}</a>`).join("")}</nav>
    <div class="tiles">${tiles}</div>
    ${sections.map(([id, title, body]) => `<section id="${id}"><h2>${escapeHtml(title)}</h2>${body}</section>`).join("")}`;
}

function privateHeaders(res: Response): Response {
  res.headers.set("cache-control", "no-store, private");
  res.headers.set("x-robots-tag", "noindex, nofollow");
  return res;
}

export async function handleConsole(request: Request, env: Env, identity: AccessIdentity): Promise<Response> {
  if (request.method !== "GET") return new Response("method not allowed", { status: 405 });
  const res = await worldStub(env).consoleSnapshot();
  if (!res.ok || !res.result) return privateHeaders(page("運営コンソール", `<h1>運営コンソール</h1><p class="error">世界の情報を取得できませんでした。</p>`, 503));
  return privateHeaders(page("運営コンソール | MCP Quest", renderConsole(res.result, identity, env.WORLD_INSTANCE || "dev")));
}

export function consoleDenied(reason: "not_configured" | "missing" | "invalid"): Response {
  const status = reason === "not_configured" ? 404 : 403;
  return privateHeaders(new Response(status === 404 ? "not found" : "forbidden", { status, headers: { "content-type": "text/plain; charset=utf-8" } }));
}
