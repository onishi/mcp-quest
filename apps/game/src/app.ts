/**
 * Non-MCP routes: OAuth authorize UI, public world page (M17, overview only),
 * the operator console (/console, behind Cloudflare Access), health, and
 * the internal admin API (M13). Admin requires a bearer token and every
 * mutating admin call needs a reason, which is written to the audit log.
 */
import { verifyAccess } from "./access.js";
import { CALLBACK_PATH, handleAuthorize, handleCallback } from "./auth.js";
import { consoleDenied, handleConsole } from "./console.js";
import { type Env, type PublicLoreEntry, worldStub } from "./env.js";
import { FEATURE_KIND } from "./console-requests.js";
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
     <p><a href="/lore">${escapeHtml(s.world.name)}百科事典</a> — 土地の伝承と、冒険で明らかになったこと</p>
     <p><a href="/inventions">発明史</a> — 冒険者の提案から世界に加わった仕組み</p>
     <section class="card"><h2>ルール</h2>
       <ul>
         <li>一話は20〜30分ほどの短い冒険です。</li>
         <li>冒険を始めるときに冒険権を1回分使います。冒険権は毎日午前4時に1回分増え、3回分まで貯まります。</li>
         <li>同時に進められる冒険は1つ。中断して後日続けることも、撤退することもできます。</li>
         <li>キャラクターは2人まで。一部のシナリオ以外は、同じキャラクターで再プレイできません。</li>
         <li>判定はサーバーがダイスで決め、やり直しはできません。</li>
         <li>冒険の結末は世界の歴史になり、世界の今後に影響するかもしれません。</li>
       </ul>
       <h3>判定</h3>
       <p>結果が分からない行動は、ダイスで判定します。<strong>1d20（20面ダイス1個）＋修正値</strong>が<strong>難易度</strong>以上なら成功です。難易度の目安は 8 容易、12 普通、16 困難、20 非常に困難。失敗すると危ない判定では、振る前にGMが難易度・修正値・成功の目安を伝えるので、挑むか、別の手を考えるかを選べます。</p>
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
    { url: `${url.origin}/`, description: "MCPサーバーで遊ぶテーブルトークRPG。チャットAIがゲームマスターになり、あなたの冒険の結末が世界の歴史になります。" },
  );
}

/** Public encyclopedia (phase 5, 5-1): known lore, open questions (title and summary only) and settled answers. */
async function publicLorePage(env: Env, url: URL): Promise<Response> {
  const res = await worldStub(env).publicLore();
  const l = res.result;
  if (!res.ok || !l) return page("百科事典 — MCP Quest", `<h1>百科事典</h1><p class="error">現在、百科事典を表示できません。</p>`, 503);
  const regions = [...new Set(l.entries.map((e) => e.region))];
  const entry = (e: PublicLoreEntry) => {
    const head = `<h3>${escapeHtml(e.title)}${e.status === "unsolved" ? ` <span class="badge">未解明</span>` : ""}</h3><p>${escapeHtml(e.summary)}</p>`;
    if (e.status !== "settled") return `<div class="lore">${head}</div>`;
    return `<div class="lore">${head}<p class="settled"><strong>冒険で明らかになったこと:</strong> ${escapeHtml(e.answer ?? "")}</p>${
      e.later ? `<p class="muted">その後: ${escapeHtml(e.later)}</p>` : ""
    }</div>`;
  };
  const sections = regions
    .map((r) => {
      const list = l.entries.filter((e) => e.region === r);
      return `<section class="card"><h2>${escapeHtml(list[0]!.region_name)}</h2>${list.map(entry).join("")}</section>`;
    })
    .join("");
  const title = `${l.world.name}百科事典 — MCP Quest`;
  return page(
    title,
    `<p><a href="/">← MCP Quest</a></p><h1>${escapeHtml(l.world.name)}百科事典</h1>
     <p class="muted">土地に伝わることと、冒険者たちの冒険で明らかになったことです。「未解明」の項目は、まだ誰も答えにたどり着いていません。答えは最初にたどり着いた冒険の結末で決まります。</p>
     ${sections || `<p class="muted">まだ項目がありません。</p>`}`,
    200,
    undefined,
    { url: `${url.origin}/lore`, description: `${l.world.name}の伝承と、冒険者たちの冒険で明らかになったこと。` },
  );
}

/**
 * Public history of inventions (phase 6, 6-4): what was added to the game from
 * players' proposals, in the operators' words. Proposers are anonymous.
 */
async function publicInventionsPage(env: Env, url: URL): Promise<Response> {
  const res = await worldStub(env).publicInventions();
  const v = res.result;
  if (!res.ok || !v) return page("発明史 — MCP Quest", `<h1>発明史</h1><p class="error">現在、発明史を表示できません。</p>`, 503);
  const items = v.inventions
    .map(
      (i) =>
        `<section class="card"><h2>${escapeHtml(i.title)}</h2><p>${escapeHtml(i.summary)}</p><p class="muted">世界日 ${escapeHtml(i.world_day)} ・ ${escapeHtml(FEATURE_KIND[i.kind] ?? "その他")} ・ ${
          i.players > 1 ? `${i.players}人の冒険者が望んだ` : "ある冒険者が望んだ"
        }</p></section>`,
    )
    .join("");
  return page(
    "発明史 — MCP Quest",
    `<p><a href="/">← MCP Quest</a></p><h1>${escapeHtml(v.world.name)}の発明史</h1>
     <p class="muted">冒険者が遊びの中で「こんなことができたら」と提案し、運営が作って世界に加えた仕組みです。新しい仕組みは、キャラクターが世界のどこかで知ったり学んだりして使えるようになります。発案者の名前は載せません。</p>
     ${items || `<p class="muted">まだありません。冒険の中で、いまの世界でできないことを望んだら、GMに伝えてみてください。</p>`}`,
    200,
    undefined,
    { url: `${url.origin}/inventions`, description: `${v.world.name}で、冒険者の提案から加わった仕組みの歴史。` },
  );
}

/** Public read-only pages and the world snapshot. HEAD is answered like GET (monitors probe with HEAD). */
const PUBLIC_GET_PATHS = new Set(["/", "/lore", "/inventions", "/api/world", "/healthz"]);

export const appHandler = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "HEAD" && PUBLIC_GET_PATHS.has(url.pathname)) {
      const res = await appHandler.fetch(new Request(request.url, { method: "GET", headers: request.headers }), env);
      return new Response(null, { status: res.status, statusText: res.statusText, headers: res.headers });
    }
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
    if (url.pathname === "/lore" && request.method === "GET") return publicLorePage(env, url);
    if (url.pathname === "/inventions" && request.method === "GET") return publicInventionsPage(env, url);
    return new Response("not found", { status: 404 });
  },
};
