/**
 * Operator actions from the console: account detail page and the audited
 * moderation operations (suspend / restore / restrict / lift / refund).
 *
 * Callers must already have passed Cloudflare Access verification
 * (access.ts). Because the browser authenticates with an Access cookie, every
 * POST is also checked for same-origin (Origin and Sec-Fetch-Site headers) to
 * block cross-site request forgery. Every operation requires a reason and is
 * written to the audit log with the Access identity as the actor.
 */
import type { AccessIdentity } from "./access.js";
import { type Env, worldStub } from "./env.js";
import { escapeHtml, page } from "./html.js";

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const REASON_MIN = 3;
const REASON_MAX = 500;
const RESTRICTION_SCOPES: Record<string, string> = {
  "game:play": "プレイ（書き込み）を禁止",
  all: "すべての操作を禁止",
};
const EXPIRY_DAYS = ["", "1", "3", "7", "30"];

export const ACTION_LABELS: Record<string, string> = {
  suspend: "アカウントを停止しました。",
  restore: "アカウントを再開しました。",
  restrict: "制限を追加しました。",
  lift: "制限を解除しました。",
  refund: "冒険権を 1 つ返却しました。",
};

export function actorOf(identity: AccessIdentity): string {
  return `access:${identity.email ?? identity.sub}`.slice(0, 128);
}

/**
 * Same-origin check for cookie-authenticated POSTs.
 *
 * Browsers send `Sec-Fetch-Site` on every request; it must be `same-origin`.
 * `Origin` is compared when it carries a value: pages served with a strict
 * Referrer-Policy make browsers send `Origin: null` even for same-origin form
 * posts, so `null` alone is not treated as cross-site. Without
 * `Sec-Fetch-Site` (older browsers, scripts) a matching `Origin` is required.
 */
export function isSameOrigin(request: Request): boolean {
  const own = new URL(request.url).origin;
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  if (origin && origin !== "null" && origin !== own) return false;
  if (site) return site === "same-origin";
  return origin === own;
}

export type ConsoleAction =
  | { op: "suspend" | "restore" | "refund"; accountId: string; reason: string }
  | { op: "restrict"; accountId: string; reason: string; scope: string; expiresAt?: string }
  | { op: "lift"; accountId: string; restrictionId: string; reason: string };

/**
 * Parse POST /console/accounts/:id/:op and validate the form. Returns an error
 * message (Japanese, for the operator) instead of throwing.
 */
export function parseAction(pathname: string, form: FormData, now = Date.now()): ConsoleAction | { error: string } {
  const m = pathname.match(/^\/console\/accounts\/([^/]+)\/(suspend|restore|restrict|lift|refund)\/?$/);
  if (!m) return { error: "不明な操作です。" };
  const accountId = decodeURIComponent(m[1]!);
  const op = m[2] as ConsoleAction["op"];
  if (!ID_RE.test(accountId)) return { error: "アカウント ID が不正です。" };
  const reason = String(form.get("reason") ?? "").trim();
  if (reason.length < REASON_MIN || reason.length > REASON_MAX) return { error: `理由を ${REASON_MIN}〜${REASON_MAX} 文字で入力してください。` };
  if (op === "restrict") {
    const scope = String(form.get("scope") ?? "");
    if (!(scope in RESTRICTION_SCOPES)) return { error: "制限の範囲が不正です。" };
    const days = String(form.get("expires_days") ?? "");
    if (!EXPIRY_DAYS.includes(days)) return { error: "期限が不正です。" };
    const expiresAt = days ? new Date(now + Number(days) * 86400000).toISOString() : undefined;
    return { op, accountId, reason, scope, expiresAt };
  }
  if (op === "lift") {
    const restrictionId = String(form.get("restriction_id") ?? "");
    if (!ID_RE.test(restrictionId)) return { error: "制限 ID が不正です。" };
    return { op, accountId, reason, restrictionId };
  }
  return { op, accountId, reason };
}

/** Headers for every console response: never cached or indexed; referrer kept within the site. */
export function privateHeaders(res: Response): Response {
  res.headers.set("cache-control", "no-store, private");
  res.headers.set("x-robots-tag", "noindex, nofollow");
  res.headers.set("referrer-policy", "same-origin");
  return res;
}

function errorPage(message: string, status: number, back?: string): Response {
  const link = back ? `<p><a href="${escapeHtml(back)}">戻る</a></p>` : "";
  return privateHeaders(page("運営コンソール", `<h1>運営コンソール</h1><p class="error">${escapeHtml(message)}</p>${link}`, status));
}

type Activity = {
  account: { account_id: string; display_name: string; role: string; status: string; trust_level: string; created_at: string };
  restrictions: Array<{ id: string; scope: string; reason: string; expires_at: string | null; created_at: string; lifted_at: string | null; created_by: string }>;
  events: Array<{ seq: number; type: string; episode_id: string | null; world_day: string; created_at: string }>;
};

export async function handleConsoleAction(request: Request, env: Env, identity: AccessIdentity, pathname: string): Promise<Response> {
  if (!isSameOrigin(request)) return errorPage("別のサイトからの操作は受け付けません。コンソールの画面から操作してください。", 403);
  const form = await request.formData().catch(() => undefined);
  if (!form) return errorPage("フォームを読み取れませんでした。", 400);
  const action = parseAction(pathname, form);
  const back = (id: string) => `/console/accounts/${encodeURIComponent(id)}`;
  if ("error" in action) {
    const m = pathname.match(/^\/console\/accounts\/([A-Za-z0-9_-]{1,64})\//);
    return errorPage(action.error, 400, m ? back(m[1]!) : "/console/accounts");
  }
  const stub = worldStub(env);
  // The account must exist (the kernel's refund would otherwise create a credit row).
  const exists = await stub.admin("accountActivity", { accountId: action.accountId });
  if (!exists.ok) return errorPage("アカウントが見つかりません。", 404, "/console/accounts");
  if (action.op === "lift") {
    const act = exists.result as Activity;
    if (!act.restrictions.some((r) => r.id === action.restrictionId)) return errorPage("この制限はこのアカウントのものではありません。", 400, back(action.accountId));
  }
  const res = await stub.admin(action.op, { ...action, actor: actorOf(identity) });
  if (!res.ok) return errorPage(`操作に失敗しました: ${res.error?.message ?? "不明なエラー"}`, 400, back(action.accountId));
  return privateHeaders(new Response(null, { status: 303, headers: { location: `${back(action.accountId)}?done=${action.op}` } }));
}

const cell = (v: unknown) => (v === null || v === undefined || v === "" ? `<span class="muted">—</span>` : escapeHtml(String(v)));
const time = (v: unknown) => (typeof v === "string" ? escapeHtml(v.replace("T", " ").slice(0, 19)) : cell(v));

function reasonField(): string {
  return `<label>理由（監査ログに残ります）<input name="reason" required minlength="${REASON_MIN}" maxlength="${REASON_MAX}"></label>`;
}

function form(accountId: string, op: string, label: string, body: string, danger = false): string {
  return `<form method="post" action="/console/accounts/${encodeURIComponent(accountId)}/${op}" class="card">
    <h3>${escapeHtml(label)}</h3>${body}${reasonField()}
    <button type="submit"${danger ? ' class="danger"' : ""}>${escapeHtml(label)}</button></form>`;
}

export function renderAccount(a: Activity, credits: number | null, audit: Array<Record<string, unknown>>, now: number, done?: string): string {
  const id = a.account.account_id;
  const active = a.restrictions.filter((r) => !r.lifted_at && (!r.expires_at || Date.parse(r.expires_at) > now));
  const flash = done && ACTION_LABELS[done] ? `<p class="card" role="status">${escapeHtml(ACTION_LABELS[done]!)}</p>` : "";
  const restrictionRows = a.restrictions
    .map((r) => {
      const state = r.lifted_at ? `解除済み（${time(r.lifted_at)}）` : r.expires_at && Date.parse(r.expires_at) <= now ? "期限切れ" : "有効";
      const lift = active.includes(r)
        ? `<form method="post" action="/console/accounts/${encodeURIComponent(id)}/lift"><input type="hidden" name="restriction_id" value="${escapeHtml(r.id)}">${reasonField()}<button type="submit" class="secondary">解除</button></form>`
        : "";
      return `<tr><td>${time(r.created_at)}</td><td class="mono">${cell(r.scope)}</td><td>${cell(r.reason)}</td><td>${time(r.expires_at)}</td><td>${escapeHtml(state)}</td><td>${cell(r.created_by)}</td><td>${lift}</td></tr>`;
    })
    .join("");
  const statusForm =
    a.account.status === "active"
      ? form(id, "suspend", "アカウントを停止", `<p class="muted">停止すると、このアカウントはすべてのツールを使えなくなります（進行中の冒険はそのまま残ります）。</p>`, true)
      : form(id, "restore", "アカウントを再開", `<p class="muted">停止を解除し、再びプレイできるようにします。</p>`);
  const scopeOptions = Object.entries(RESTRICTION_SCOPES)
    .map(([k, v]) => `<option value="${escapeHtml(k)}">${escapeHtml(v)}（${escapeHtml(k)}）</option>`)
    .join("");
  const expiryOptions = EXPIRY_DAYS.map((d) => `<option value="${d}">${d ? `${d} 日後` : "期限なし"}</option>`).join("");
  const restrictForm = form(
    id,
    "restrict",
    "制限を追加",
    `<label>範囲<select name="scope">${scopeOptions}</select></label><label>期限<select name="expires_days">${expiryOptions}</select></label>`,
  );
  const refundForm = form(id, "refund", "冒険権を 1 つ返却", `<p class="muted">サーバー障害などで冒険権が無駄になったときに使います（上限 3）。</p>`);
  const events = a.events
    .map((e) => `<tr><td class="mono">${cell(e.seq)}</td><td>${time(e.created_at)}</td><td>${cell(e.world_day)}</td><td class="mono">${cell(e.type)}</td><td class="mono">${cell(e.episode_id)}</td></tr>`)
    .join("");
  const auditRows = audit
    .map((r) => `<tr><td>${time(r.created_at)}</td><td>${cell(r.actor)}</td><td class="mono">${cell(r.action)}</td><td>${cell(r.reason)}</td></tr>`)
    .join("");
  const tbl = (head: string[], rows: string) =>
    rows ? `<div class="scroll"><table><thead><tr>${head.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="muted">まだありません。</p>`;
  return `${flash}
    <h1>${escapeHtml(a.account.display_name)}</h1>
    <p><a href="/console/accounts">← アカウント一覧</a></p>
    <table><tbody>
      <tr><th>ID</th><td class="mono">${escapeHtml(id)}</td></tr>
      <tr><th>状態</th><td><span class="badge ${escapeHtml(a.account.status)}">${escapeHtml(a.account.status)}</span></td></tr>
      <tr><th>役割・信頼度</th><td>${cell(a.account.role)} / ${cell(a.account.trust_level)}</td></tr>
      <tr><th>冒険権</th><td>${cell(credits)}</td></tr>
      <tr><th>有効な制限</th><td>${active.length ? active.map((r) => `<span class="mono">${escapeHtml(r.scope)}</span>`).join("、") : "なし"}</td></tr>
      <tr><th>作成</th><td>${time(a.account.created_at)}</td></tr>
    </tbody></table>
    <h2>操作</h2>
    <div class="ops">${statusForm}${restrictForm}${refundForm}</div>
    <h2>制限の履歴</h2>${tbl(["追加", "範囲", "理由", "期限", "状態", "追加者", ""], restrictionRows)}
    <h2>このアカウントへの運営操作</h2>${tbl(["日時", "操作者", "操作", "理由"], auditRows)}
    <h2>最近のイベント（最新 ${a.events.length} 件）</h2>${tbl(["#", "日時", "世界日", "種類", "冒険"], events)}`;
}

export const ACCOUNT_STYLE = `
.ops{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px}
.ops .card{margin:0}.ops h3{margin:0 0 .5rem}
select{display:block;width:100%;padding:.6rem;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--fg);font:inherit}
button.danger{background:var(--err)}
`;

/** GET /console/accounts/:id */
export async function accountPage(env: Env, pathname: string, url: URL, wrap: (title: string, body: string) => Response): Promise<Response> {
  const m = pathname.match(/^\/console\/accounts\/([^/]+)\/?$/);
  const id = m ? decodeURIComponent(m[1]!) : "";
  if (!ID_RE.test(id)) return errorPage("アカウントが見つかりません。", 404, "/console/accounts");
  const stub = worldStub(env);
  const [act, snap] = await Promise.all([stub.admin("accountActivity", { accountId: id }), stub.consoleSnapshot()]);
  if (!act.ok) return errorPage("アカウントが見つかりません。", 404, "/console/accounts");
  const credits = (snap.result?.accounts.find((a) => a.account_id === id)?.credits as number | null | undefined) ?? null;
  const audit = await stub.admin("audit", {});
  const mine = ((audit.result as Array<Record<string, unknown>> | undefined) ?? []).filter((r) => r.target === id);
  const a = act.result as Activity;
  return wrap(`${a.account.display_name} | 運営コンソール`, renderAccount(a, credits, mine, Date.now(), url.searchParams.get("done") ?? undefined));
}
