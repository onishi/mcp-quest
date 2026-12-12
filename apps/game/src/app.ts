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
    "MCP Quest — MCPサーバーで遊ぶテーブルトークRPG",
    `<h1 class="logo"><img src="/logo.webp" alt="MCP Quest" width="960" height="480"></h1>
     <p class="lead">MCPサーバーで遊ぶテーブルトークRPG</p>
     <p class="muted tagline">一日一話、あなたの冒険が世界の歴史になる。</p>
     <section class="card howto"><h2>遊び方</h2>
       <p>AIクライアントにこの MCP サーバーをコネクタとして追加すると、AIがゲームマスターになって冒険が始まります。</p>
       <p class="key"><code id="mcp-url">${escapeHtml(`${url.origin}/mcp`)}</code></p>
       <p><span id="mcp-url-copy" hidden><button type="button">URL をコピー</button></span>
         <span class="muted" id="mcp-url-status" role="status"></span></p>
       <ol>
         <li>Claude などリモートMCPに対応したAIクライアントで「カスタムコネクタを追加」を開き、上の URL を貼り付けます。接続時に Wagaya ID でログインします。</li>
         <li>AIに「MCP Quest を始めたい」と話しかけます。AIがゲームマスターになり、キャラクター作り（種族は人間・エルフ・ドワーフ、職業は戦士・魔法使い・盗賊・僧侶）から案内します。</li>
         <li>冒険を選んだら、したいことを自由に言葉で伝えてください。話す、調べる、戦う、逃げる、思いついたことは何でも試せます。</li>
       </ol>
     </section>
     <section class="card"><h2>${escapeHtml(s.world.name)}の現在（世界日 ${escapeHtml(s.world.day)}）</h2><p>${escapeHtml(s.world.intro)}</p></section>
     ${s.events.length ? `<section class="card"><h2>最近の出来事</h2><ul>${s.events.map((e) => `<li>${escapeHtml(e)}</li>`).join("")}</ul><p class="muted">冒険者たちの冒険で確定した出来事です。</p></section>` : ""}
     <section class="card"><h2>ルール</h2>
       <ul>
         <li>一話は10〜15行動ほど、20〜30分で終わる短い冒険です。</li>
         <li>冒険を始めるときに冒険権を1回分使います。冒険権は日本時間の午前4時に1回分増え、3回分まで貯まります。中断した冒険の再開には使いません。</li>
         <li>同時に進められる冒険は1つです。途中で中断して後日続けることも、撤退して切り上げることもできます。</li>
         <li>キャラクターは2人まで作れます。2人目は冒険を1つ終えてからです。決着をつけた冒険は、同じキャラクターではもう遊べません（護衛の依頼は何度でも受けられます）。</li>
         <li>判定はサーバーがダイスで決めます。結果や報酬は後から変えられず、やり直しもできません。失敗も物語の一部です。</li>
         <li>冒険の結末は世界の歴史になります。同じ事件はほかの冒険者も遊べますが、最初についた決着が世界の正史になり、村の噂やその後の冒険が変わります。</li>
         <li>冒険者の名前は、このページには出ません。</li>
       </ul>
       <h3>判定</h3>
       <p>結果が分からない行動は、ダイスで判定します。<strong>1d20（20面ダイス1個）＋修正値</strong>が<strong>難易度</strong>以上なら成功です。難易度の目安は 8 容易、12 普通、16 困難、20 非常に困難。</p>
       <h3>パラメータ</h3>
       <ul>
         <li><strong>能力値</strong>: 筋力・敏捷・知力・意志・魅力・知覚の6つ。−1〜+3 で、職業と種族で決まります。</li>
         <li><strong>技能</strong>: 運動・隠密・説得・知覚など11種類。それぞれ能力値の1つに対応し、修正値はその能力値。職業の得意な技能（戦士なら運動と威圧）はさらに +2。</li>
         <li><strong>HP</strong>: 体力。0 になると戦闘不能になり、冒険は救助されて終わります（キャラクターが死ぬことはありません）。</li>
         <li><strong>MP</strong>: 呪文に使います。魔法使いは火矢や灯火、僧侶は癒しの祈りや聖撃を唱えられます。</li>
         <li><strong>攻撃と防御</strong>: 攻撃は 1d20＋武器の能力値＋習熟 が敵の防御以上で命中。あなたの防御は 10＋敏捷＋鎧です。</li>
         <li><strong>成長</strong>: 経験値100ごとにレベルが上がり、最大HPが2増えます。2レベルごとに習熟が +1。</li>
       </ul>
     </section>`,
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
