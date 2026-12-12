/**
 * Non-MCP routes: OAuth authorize UI, public world page (M17, overview only),
 * the operator console (/console, behind Cloudflare Access), health, and
 * the internal admin API (M13). Admin requires a bearer token and every
 * mutating admin call needs a reason, which is written to the audit log.
 */
import { verifyAccess } from "./access.js";
import { CALLBACK_PATH, handleAuthorize, handleCallback } from "./auth.js";
import { consoleDenied, handleConsole } from "./console.js";
import { type Env, worldStub } from "./env.js";
import { escapeHtml, page } from "./html.js";

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data, null, 2), { status, headers: { "content-type": "application/json; charset=utf-8" } });
}

function timingSafeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

async function handleAdmin(request: Request, env: Env, url: URL): Promise<Response> {
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!env.ADMIN_TOKEN || !timingSafeEqual(token, env.ADMIN_TOKEN)) return json({ error: "unauthorized" }, 401);
  const stub = worldStub(env);
  const body = request.method === "POST" ? ((await request.json().catch(() => ({}))) as Record<string, unknown>) : {};
  const parts = url.pathname.replace(/^\/admin\/?/, "").split("/").filter(Boolean);
  const actor = String(request.headers.get("x-admin-actor") ?? "admin").slice(0, 64);
  const needReason = () => {
    if (!body.reason || String(body.reason).trim().length < 3) throw new Error("reason is required");
  };
  let op: string;
  const args: Record<string, unknown> = { ...body, actor };
  try {
    const [a, b, c] = parts;
    if (request.method === "POST" && a === "invites") op = "createInvite";
    else if (request.method === "GET" && a === "accounts" && !b) op = "listAccounts";
    else if (request.method === "GET" && a === "accounts" && b) (op = "accountActivity"), (args.accountId = b);
    else if (request.method === "POST" && a === "accounts" && b && c === "suspend") (needReason(), (op = "suspend"), (args.accountId = b));
    else if (request.method === "POST" && a === "accounts" && b && c === "restore") (needReason(), (op = "restore"), (args.accountId = b));
    else if (request.method === "POST" && a === "accounts" && b && c === "restrictions") (needReason(), (op = "restrict"), (args.accountId = b));
    else if (request.method === "POST" && a === "accounts" && b && c === "refund") (needReason(), (op = "refund"), (args.accountId = b));
    else if (request.method === "POST" && a === "restrictions" && b && c === "lift") (needReason(), (op = "lift"), (args.restrictionId = b));
    else if (request.method === "GET" && a === "audit") op = "audit";
    else if (request.method === "GET" && a === "feature-requests") op = "featureRequests";
    else if (request.method === "GET" && a === "outbox") op = "outbox";
    else return json({ error: "not found" }, 404);
  } catch (e) {
    return json({ error: String((e as Error).message) }, 400);
  }
  const res = await stub.admin(op, args);
  return json(res.ok ? res.result ?? { ok: true } : { error: res.error }, res.ok ? 200 : 400);
}

async function publicHome(env: Env, url: URL): Promise<Response> {
  const res = await worldStub(env).publicSnapshot();
  const s = res.result;
  if (!res.ok || !s) return page("MCP Quest", `<h1>MCP Quest</h1><p class="error">現在、世界の情報を取得できません。プレイには影響しない場合があります。</p>`, 503);
  return page(
    "MCP Quest",
    `<h1 class="logo"><img src="/logo.webp" alt="MCP Quest" width="960" height="480"></h1>
     <p class="muted">一日一話、あなたの冒険が世界の歴史になる。</p>
     <section class="card"><h2>${escapeHtml(s.world.name)}の現在（世界日 ${escapeHtml(s.world.day)}）</h2><p>${escapeHtml(s.world.intro)}</p></section>
     ${s.events.length ? `<section class="card"><h2>最近の出来事</h2><ul>${s.events.map((e) => `<li>${escapeHtml(e)}</li>`).join("")}</ul><p class="muted">冒険者たちの冒険で確定した出来事です（毎朝 4 時に更新）。</p></section>` : ""}
     ${s.adventures?.length ? `<section class="card"><h2>冒険録</h2><ul>${s.adventures.map((e) => `<li>${escapeHtml(e)}</li>`).join("")}</ul><p class="muted">終わった冒険の記録です。冒険者の名前は伏せています（毎朝 4 時に更新）。</p></section>` : ""}
     <section class="card"><h2>遊び方</h2>
       <p>Claude などリモートMCPに対応したAIクライアントでカスタムコネクタを追加し、次のURLを指定してください。接続時に Wagaya ID でログインします。</p>
       <p><code id="mcp-url" style="overflow-wrap:anywhere">${escapeHtml(`${url.origin}/mcp`)}</code>
         <span id="mcp-url-copy" hidden><button class="secondary" type="button">URL をコピー</button></span>
         <span class="muted" id="mcp-url-status" role="status"></span></p>
       <p class="muted">冒険者 ${s.stats.accounts} 人 / 完了した冒険 ${s.stats.completed_adventures} 件</p></section>`,
    200,
    `
      const copyControl = document.getElementById("mcp-url-copy");
      const url = document.getElementById("mcp-url").textContent;
      const status = document.getElementById("mcp-url-status");
      if (navigator.clipboard?.writeText) {
        copyControl.hidden = false;
        copyControl.querySelector("button").addEventListener("click", async () => {
          status.textContent = "";
          try {
            await navigator.clipboard.writeText(url);
            status.textContent = "コピーしました";
          } catch {
            status.textContent = "URL を選択してコピーしてください";
          }
        });
      }
    `,
  );
}

export const appHandler = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/authorize") return handleAuthorize(request, env);
    if (url.pathname === CALLBACK_PATH) return handleCallback(request, env);
    if (url.pathname === "/healthz") return json({ ok: true });
    if (url.pathname === "/api/world" && request.method === "GET") {
      const res = await worldStub(env).publicSnapshot();
      return json(res.ok ? res.result : { error: res.error }, res.ok ? 200 : 503);
    }
    if (url.pathname === "/console" || url.pathname.startsWith("/console/")) {
      const access = await verifyAccess(request, env);
      return access.ok ? handleConsole(request, env, access.identity, url.pathname) : consoleDenied(access.reason);
    }
    if (url.pathname.startsWith("/admin")) return handleAdmin(request, env, url);
    if (url.pathname === "/" && request.method === "GET") return publicHome(env, url);
    return new Response("not found", { status: 404 });
  },
};
