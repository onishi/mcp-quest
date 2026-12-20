/**
 * Feature requests in the console (phase 6, 6-2): the page of one request and
 * the audited operations on it (move to the next state, fold into another as a
 * duplicate). Same rules as the account operations (console-ops.ts): callers
 * have passed Cloudflare Access, every POST is checked for same-origin, every
 * operation needs a reason and is written to the audit log with the Access
 * identity as the actor. The request text is player input: always escaped.
 */
import type { AccessIdentity } from "./access.js";
import { actorOf, isSameOrigin, privateHeaders } from "./console-ops.js";
import { type Env, worldStub } from "./env.js";
import { escapeHtml, page } from "./html.js";

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const REASON_MIN = 3;
const REASON_MAX = 500;
const NOTE_MAX = 200;
const INVENTION_TITLE_MAX = 40;
const INVENTION_SUMMARY_MAX = 300;

export const FEATURE_STATUS: Record<string, string> = {
  submitted: "受付",
  triaged: "整理済み",
  planned: "予定",
  in_progress: "実装中",
  testing: "テスト中",
  review: "審査中",
  released: "公開",
  deferred: "保留",
  rejected: "見送り",
  failed: "失敗（再開できる）",
  merged: "重複としてまとめた",
};
export const FEATURE_KIND: Record<string, string> = {
  companion: "仲間",
  crafting: "制作",
  magic: "魔法",
  skill: "技能",
  society: "社会",
  other: "その他",
  unsupported_action: "対応していない行動",
};

/** phase 6, 6-6: the daily LLM triage draft's view of one request (checked by the Kernel; advice only). */
export type TriageSuggestion = { world_day: string; duplicate_of: string | null; approach: string; note: string; related: string[] };
export const TRIAGE_APPROACH: Record<string, string> = { data: "設定（データ）で", dsl: "冒険（DSL）で", code: "コードが要る", unclear: "読み取れない" };
export function triageText(s: TriageSuggestion | null | undefined): string {
  if (!s) return "";
  return [
    TRIAGE_APPROACH[s.approach] ?? s.approach,
    s.duplicate_of ? `重複の候補 ${s.duplicate_of}` : "",
    s.note,
    s.related.length ? `関係: ${s.related.join("、")}` : "",
    `（${s.world_day}）`,
  ]
    .filter(Boolean)
    .join(" ／ ");
}

export type RequestAction =
  | { op: "featureStatus"; requestId: string; to: string; reason: string; publicNote?: string; inventionTitle?: string; inventionSummary?: string }
  | { op: "featureMerge"; requestId: string; into: string; reason: string };

/** Parse POST /console/requests/:id/(status|merge). Returns an error message (Japanese, for the operator) instead of throwing. */
export function parseRequestAction(pathname: string, form: FormData): RequestAction | { error: string } {
  const m = pathname.match(/^\/console\/requests\/([^/]+)\/(status|merge)\/?$/);
  if (!m) return { error: "不明な操作です。" };
  const requestId = decodeURIComponent(m[1]!);
  if (!ID_RE.test(requestId)) return { error: "要望 ID が不正です。" };
  const reason = String(form.get("reason") ?? "").trim();
  if (reason.length < REASON_MIN || reason.length > REASON_MAX) return { error: `理由を ${REASON_MIN}〜${REASON_MAX} 文字で入力してください。` };
  if (m[2] === "merge") {
    const into = String(form.get("into") ?? "").trim();
    if (!ID_RE.test(into)) return { error: "まとめ先の要望 ID が不正です。" };
    return { op: "featureMerge", requestId, into, reason };
  }
  const to = String(form.get("to") ?? "");
  if (!(to in FEATURE_STATUS) || to === "merged") return { error: "状態が不正です。" };
  const note = String(form.get("public_note") ?? "").trim();
  if (note.length > NOTE_MAX) return { error: `本人へのひとことは ${NOTE_MAX} 文字までです。` };
  const inventionTitle = String(form.get("invention_title") ?? "").trim();
  const inventionSummary = String(form.get("invention_summary") ?? "").trim();
  if (to === "released" && (!inventionTitle || !inventionSummary)) return { error: "公開にするときは、発明史の見出しと説明を入力してください。" };
  if (inventionTitle.length > INVENTION_TITLE_MAX || inventionSummary.length > INVENTION_SUMMARY_MAX)
    return { error: `発明史の見出しは ${INVENTION_TITLE_MAX} 文字、説明は ${INVENTION_SUMMARY_MAX} 文字までです。` };
  return {
    op: "featureStatus",
    requestId,
    to,
    reason,
    ...(note ? { publicNote: note } : {}),
    ...(to === "released" ? { inventionTitle, inventionSummary } : {}),
  };
}

function errorPage(message: string, status: number, back = "/console/feature-requests"): Response {
  return privateHeaders(page("運営コンソール", `<h1>運営コンソール</h1><p class="error">${escapeHtml(message)}</p><p><a href="${escapeHtml(back)}">戻る</a></p>`, status));
}

export async function handleRequestAction(request: Request, env: Env, identity: AccessIdentity, pathname: string): Promise<Response> {
  if (!isSameOrigin(request)) return errorPage("別のサイトからの操作は受け付けません。コンソールの画面から操作してください。", 403);
  const form = await request.formData().catch(() => undefined);
  if (!form) return errorPage("フォームを読み取れませんでした。", 400);
  const action = parseRequestAction(pathname, form);
  if ("error" in action) return errorPage(action.error, 400);
  const back = `/console/requests/${encodeURIComponent(action.requestId)}`;
  const res = await worldStub(env).admin(action.op, { ...action, actor: actorOf(identity) });
  if (!res.ok) return errorPage(`操作に失敗しました: ${res.error?.message ?? "不明なエラー"}`, 400, back);
  return privateHeaders(new Response(null, { status: 303, headers: { location: `${back}?done=${action.op}` } }));
}

type Detail = {
  id: string;
  status: string;
  effective_status: string;
  canonical_id: string | null;
  kind: string;
  text: string;
  region: string | null;
  world_day: string;
  created_at: string;
  duplicates: Array<{ id: string; world_day: string; kind: string; text: string }>;
  history: Array<{ from_status: string | null; to_status: string; canonical_id: string | null; actor: string; reason: string; public_note: string | null; created_at: string }>;
  next: string[];
  suggestion?: TriageSuggestion | null;
};

const cell = (v: unknown) => (v === null || v === undefined || v === "" ? `<span class="muted">—</span>` : escapeHtml(String(v)));
const time = (v: unknown) => (typeof v === "string" ? escapeHtml(v.replace("T", " ").slice(0, 19)) : cell(v));
const label = (s: string | null | undefined) => (s ? (FEATURE_STATUS[s] ?? s) : "");
const reasonField = () => `<label>理由（監査ログに残ります）<input name="reason" required minlength="${REASON_MIN}" maxlength="${REASON_MAX}"></label>`;

export function renderRequest(d: Detail, done?: string): string {
  const id = encodeURIComponent(d.id);
  const flash = done ? `<p class="card" role="status">${done === "featureMerge" ? "重複としてまとめました。" : "状態を変えました。"}</p>` : "";
  const options = d.next.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(label(s))}（${escapeHtml(s)}）</option>`).join("");
  const ops = d.canonical_id
    ? `<p class="muted">この要望は <a href="/console/requests/${encodeURIComponent(d.canonical_id)}" class="mono">${escapeHtml(d.canonical_id)}</a> の重複です。状態はまとめ先に従います。</p>`
    : `<div class="ops">${
        options
          ? `<form method="post" action="/console/requests/${id}/status" class="card"><h3>状態を進める</h3><label>次の状態<select name="to">${options}</select></label><label>本人へのひとこと（任意、${NOTE_MAX}字まで。提案者に見せる言葉。まとめた重複の提案者にも見える）<input name="public_note" maxlength="${NOTE_MAX}"></label>${
              d.next.includes("released")
                ? `<fieldset><legend>公開にするときだけ: 発明史（<a href="/inventions">/inventions</a>）に載せる言葉。プレイヤーの言葉を写さず、運営の言葉で書く。発案者は載せない</legend><label>見出し（${INVENTION_TITLE_MAX}字まで）<input name="invention_title" maxlength="${INVENTION_TITLE_MAX}"></label><label>説明（${INVENTION_SUMMARY_MAX}字まで）<textarea name="invention_summary" maxlength="${INVENTION_SUMMARY_MAX}" rows="3"></textarea></label></fieldset>`
                : ""
            }${reasonField()}<button type="submit">状態を変える</button></form>`
          : `<p class="muted">この状態からは進められません。</p>`
      }<form method="post" action="/console/requests/${id}/merge" class="card"><h3>重複としてまとめる</h3><label>まとめ先の要望 ID<input name="into" required pattern="[A-Za-z0-9_-]{1,64}"></label>${reasonField()}<button type="submit" class="secondary">まとめる</button></form></div>`;
  const tbl = (head: string[], rows: string[]) =>
    rows.length ? `<div class="scroll"><table><thead><tr>${head.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>` : `<p class="muted">まだありません。</p>`;
  return `${flash}
    <h1>機能要望 <span class="mono">${escapeHtml(d.id)}</span></h1>
    <p><a href="/console/feature-requests">← 機能要望の一覧</a></p>
    <table><tbody>
      <tr><th>内容（プレイヤーの言葉）</th><td>${cell(d.text)}</td></tr>
      <tr><th>種類</th><td>${cell(FEATURE_KIND[d.kind] ?? d.kind)}</td></tr>
      <tr><th>状態</th><td>${cell(label(d.effective_status))}${d.canonical_id ? `（重複。元の状態 ${cell(label(d.status))}）` : ""}</td></tr>
      <tr><th>地域・世界日</th><td>${cell(d.region)} / ${cell(d.world_day)}</td></tr>
      <tr><th>下書きの見立て（LLM、参考）</th><td>${cell(triageText(d.suggestion))}${
        d.suggestion?.duplicate_of ? ` <a class="mono" href="/console/requests/${encodeURIComponent(d.suggestion.duplicate_of)}">候補を見る</a>` : ""
      }</td></tr>
    </tbody></table>
    <h2>操作</h2>${ops}
    <h2>まとめた重複（${d.duplicates.length} 件）</h2>${tbl(["ID", "世界日", "内容"], d.duplicates.map((x) => `<tr><td><a class="mono" href="/console/requests/${encodeURIComponent(x.id)}">${escapeHtml(x.id)}</a></td><td>${cell(x.world_day)}</td><td>${cell(x.text)}</td></tr>`))}
    <h2>履歴</h2>${tbl(
      ["日時", "変更", "操作者", "理由", "本人へのひとこと"],
      d.history.map(
        (h) =>
          `<tr><td>${time(h.created_at)}</td><td>${h.to_status === "merged" ? `重複として ${cell(h.canonical_id)} へ` : `${cell(label(h.from_status))} → ${cell(label(h.to_status))}`}</td><td>${cell(h.actor)}</td><td>${cell(h.reason)}</td><td>${cell(h.public_note)}</td></tr>`,
      ),
    )}`;
}

/** GET /console/requests/:id */
export async function requestPage(env: Env, pathname: string, url: URL, wrap: (title: string, body: string) => Response): Promise<Response> {
  const m = pathname.match(/^\/console\/requests\/([^/]+)\/?$/);
  const id = m ? decodeURIComponent(m[1]!) : "";
  if (!ID_RE.test(id)) return errorPage("機能要望が見つかりません。", 404);
  const res = await worldStub(env).admin("featureRequestDetail", { requestId: id });
  if (!res.ok) return errorPage("機能要望が見つかりません。", 404);
  return wrap(`機能要望 ${id} | 運営コンソール`, renderRequest(res.result as Detail, url.searchParams.get("done") ?? undefined));
}
