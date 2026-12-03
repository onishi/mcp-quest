/**
 * OAuth gateway login (M03): this Worker is the authorization server for MCP
 * clients (tokens bound to `${origin}/mcp`, scope `game:play`, issued by
 * workers-oauth-provider) and an OIDC client of Wagaya ID upstream.
 *
 *  1. GET  /authorize       consent page (client name, redirect host)
 *  2. POST /authorize       approve → redirect to Wagaya ID (Authorization Code
 *                           + PKCE S256 + state + nonce)
 *  3. GET  /oauth/callback  code exchange with client_secret_basic; ID token
 *                           signature / iss / aud / exp / nonce verified by
 *                           openid-client. The user is identified by (iss, sub).
 *  4. Unknown (iss, sub):   invite code + display name (new account), or the
 *                           old MCP Quest access key to link an existing account.
 *
 * Wagaya ID tokens never leave this module: MCP clients receive only gateway
 * tokens, and props carry only the account id.
 */
import type { AuthRequest } from "@cloudflare/workers-oauth-provider";
import * as oidc from "openid-client";
import { type Env, worldStub } from "./env.js";
import { escapeHtml, page } from "./html.js";

/** Legacy issuer for access-key accounts (SHA-256(key) is the subject). Used only for linking. */
export const KEY_ISSUER = "mcp-quest:key";
export const GAME_SCOPES = ["game:play"];
export const CALLBACK_PATH = "/oauth/callback";
const UPSTREAM_SCOPE = "openid profile";
const PENDING_TTL = 600;

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ------------------------------------------------------------ upstream OIDC

const configs = new Map<string, Promise<oidc.Configuration>>();

function wagayaConfig(env: Env): Promise<oidc.Configuration> {
  const issuer = env.WAGAYA_ISSUER;
  const clientId = env.WAGAYA_CLIENT_ID;
  const secret = env.WAGAYA_CLIENT_SECRET;
  if (!issuer || !clientId || !secret) return Promise.reject(new Error("Wagaya ID is not configured"));
  const url = new URL(issuer);
  const local = url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
  if (url.protocol !== "https:" && !local) return Promise.reject(new Error("WAGAYA_ISSUER must be https"));
  const key = `${issuer}\n${clientId}`;
  let p = configs.get(key);
  if (!p) {
    p = oidc
      .discovery(url, clientId, undefined, oidc.ClientSecretBasic(secret), { execute: local ? [oidc.allowInsecureRequests] : [] })
      .then((c) => {
        oidc.enableNonRepudiationChecks(c);
        return c;
      });
    p.catch(() => configs.delete(key));
    configs.set(key, p);
  }
  return p;
}

function publicOrigin(env: Env, request: Request): string {
  return env.PUBLIC_ORIGIN || new URL(request.url).origin;
}

// ------------------------------------------------------------ pages

function withHeaders(res: Response, headers: Headers): Response {
  headers.forEach((v, k) => res.headers.append(k, v));
  return res;
}

function errorPage(message: string, status = 400): Response {
  return page("エラー", `<h1>接続できませんでした</h1><p class="error">${escapeHtml(message)}</p><p class="muted">AIクライアントから接続をやり直してください。</p>`, status);
}

async function consentPage(env: Env, authReq: AuthRequest): Promise<Response> {
  const d = await env.OAUTH_PROVIDER.describeConsent(authReq);
  const { handle, headers } = await env.OAUTH_PROVIDER.beginConsent(authReq);
  const client = escapeHtml(d.clientName ?? authReq.clientId);
  const body = `
    <h1>MCP Quest に接続</h1>
    <p><strong>${client}</strong>（${escapeHtml(d.redirectHost)}）を接続すると、AI チャットであなたのキャラクターの冒険を進め、その進行を MCP Quest に保存できます。</p>
    ${d.redirectIsLoopback ? `<p class="error">接続先はこのコンピューター上のアプリです。心当たりがなければ拒否してください。</p>` : ""}
    <form method="post">
      <input type="hidden" name="handle" value="${escapeHtml(handle)}">
      <input type="hidden" name="mode" value="wagaya">
      <button type="submit">Wagaya ID で MCP Quest に接続</button>
    </form>
    <form method="post"><input type="hidden" name="handle" value="${escapeHtml(handle)}"><input type="hidden" name="mode" value="deny"><button class="secondary" type="submit">拒否する</button></form>`;
  return withHeaders(page("MCP Quest に接続", body), headers);
}

interface Pending {
  issuer: string;
  subject: string;
  name?: string;
}

const pendingKey = async (handle: string) => `wagaya:pending:${await sha256Hex(handle)}`;

/** First Wagaya ID login with no linked account: create one with an invite, or link an access-key account. */
async function onboardingPage(env: Env, authReq: AuthRequest, pending: Pending, error?: string, extraHeaders?: Headers): Promise<Response> {
  const { handle, headers } = await env.OAUTH_PROVIDER.beginConsent(authReq);
  await env.OAUTH_KV.put(await pendingKey(handle), JSON.stringify(pending), { expirationTtl: PENDING_TTL });
  const h = escapeHtml(handle);
  const body = `
    <h1>はじめての接続</h1>
    <p class="muted">Wagaya ID でログインしました。この ID に紐付く MCP Quest のアカウントはまだありません。</p>
    ${error ? `<p class="error">${escapeHtml(error)}</p>` : ""}
    <section class="card">
      <h2>はじめての方（招待コード）</h2>
      <form method="post">
        <input type="hidden" name="handle" value="${h}"><input type="hidden" name="mode" value="register">
        <label>招待コード<input name="invite" required maxlength="64" autocomplete="off"></label>
        <label>表示名<input name="display_name" required maxlength="32" value="${escapeHtml((pending.name ?? "").slice(0, 32))}"></label>
        <button type="submit">アカウントを作成して接続</button>
      </form>
    </section>
    <section class="card">
      <h2>以前のアクセスキーをお持ちの方</h2>
      <p class="muted">既存のアカウントをこの Wagaya ID に紐付けます。紐付け後はアクセスキーなしで接続できます。</p>
      <form method="post">
        <input type="hidden" name="handle" value="${h}"><input type="hidden" name="mode" value="link">
        <label>アクセスキー<input name="access_key" required maxlength="80" autocomplete="current-password" type="password"></label>
        <button type="submit">アカウントを紐付けて接続</button>
      </form>
    </section>
    <form method="post"><input type="hidden" name="handle" value="${h}"><input type="hidden" name="mode" value="deny"><button class="secondary" type="submit">やめる</button></form>`;
  const res = withHeaders(page("はじめての接続", body), headers);
  if (extraHeaders) withHeaders(res, extraHeaders);
  return res;
}

// ------------------------------------------------------------ completion

async function complete(env: Env, authReq: AuthRequest, accountId: string, issuer: string, headers: Headers): Promise<Response> {
  const status = await worldStub(env).accountStatus(accountId);
  if (!status.ok || status.result !== "active") return withHeaders(errorPage("このアカウントは現在利用できません。", 403), headers);
  const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
    request: authReq,
    userId: accountId,
    metadata: { issuer },
    scope: GAME_SCOPES,
    props: { accountId },
  });
  const out = new Headers(headers);
  out.set("location", redirectTo);
  out.set("cache-control", "no-store");
  return new Response(null, { status: 302, headers: out });
}

// ------------------------------------------------------------ handlers

export async function handleAuthorize(request: Request, env: Env): Promise<Response> {
  if (request.method === "GET") {
    let authReq: AuthRequest;
    try {
      authReq = await env.OAUTH_PROVIDER.parseAuthRequest(request);
    } catch {
      return errorPage("認可リクエストが不正です。");
    }
    return consentPage(env, authReq);
  }
  if (request.method !== "POST") return new Response("method not allowed", { status: 405 });

  const form = await request.formData();
  const handle = String(form.get("handle") ?? "");
  const mode = String(form.get("mode") ?? "");
  const pKey = await pendingKey(handle);
  if (mode === "deny") {
    try {
      const denied = await env.OAUTH_PROVIDER.denyConsent(request, handle);
      await env.OAUTH_KV.delete(pKey);
      return new Response(null, { status: 302, headers: denied.headers });
    } catch {
      return errorPage("フォームの有効期限が切れました。");
    }
  }

  let approved: Awaited<ReturnType<Env["OAUTH_PROVIDER"]["approveConsent"]>>;
  try {
    approved = await env.OAUTH_PROVIDER.approveConsent(request, handle, { scope: GAME_SCOPES });
  } catch {
    return errorPage("フォームの有効期限が切れました。");
  }
  const authReq = approved.request;

  if (mode === "wagaya") {
    let config: oidc.Configuration;
    try {
      config = await wagayaConfig(env);
    } catch (e) {
      console.error("wagaya discovery failed", (e as Error).message);
      return withHeaders(errorPage("Wagaya ID に接続できません。しばらくしてからお試しください。", 503), approved.headers);
    }
    const verifier = oidc.randomPKCECodeVerifier();
    const nonce = oidc.randomNonce();
    const { state, headers } = await env.OAUTH_PROVIDER.beginUpstream(authReq, { data: { verifier, nonce }, headers: approved.headers });
    const dest = oidc.buildAuthorizationUrl(config, {
      redirect_uri: `${publicOrigin(env, request)}${CALLBACK_PATH}`,
      scope: UPSTREAM_SCOPE,
      state,
      nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: "S256",
    });
    const out = new Headers(headers);
    out.set("location", dest.href);
    out.set("cache-control", "no-store");
    return new Response(null, { status: 302, headers: out });
  }

  // Onboarding forms: the Wagaya identity was verified at the callback and stored under this handle.
  const raw = await env.OAUTH_KV.get(pKey);
  await env.OAUTH_KV.delete(pKey);
  if (!raw) return withHeaders(errorPage("ログインの有効期限が切れました。"), approved.headers);
  const pending = JSON.parse(raw) as Pending;
  const stub = worldStub(env);

  if (mode === "register") {
    const res = await stub.redeemInvite({
      code: String(form.get("invite") ?? "").trim(),
      displayName: String(form.get("display_name") ?? ""),
      issuer: pending.issuer,
      subject: pending.subject,
    });
    if (!res.ok || !res.result) return onboardingPage(env, authReq, pending, res.error?.message ?? "登録に失敗しました。", approved.headers);
    return complete(env, authReq, res.result.account_id, pending.issuer, approved.headers);
  }
  if (mode === "link") {
    const key = String(form.get("access_key") ?? "").trim().toUpperCase();
    const found = key ? await stub.resolveIdentity(KEY_ISSUER, await sha256Hex(key)) : undefined;
    if (!found?.ok || !found.result) return onboardingPage(env, authReq, pending, "アクセスキーが正しくありません。", approved.headers);
    const linked = await stub.linkIdentity({ accountId: found.result, issuer: pending.issuer, subject: pending.subject });
    if (!linked.ok || !linked.result) return onboardingPage(env, authReq, pending, linked.error?.message ?? "紐付けに失敗しました。", approved.headers);
    return complete(env, authReq, linked.result.account_id, pending.issuer, approved.headers);
  }
  return onboardingPage(env, authReq, pending, "不正なリクエストです。", approved.headers);
}

export async function handleCallback(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") return new Response("method not allowed", { status: 405 });
  let resumed: Awaited<ReturnType<typeof env.OAUTH_PROVIDER.finishUpstream<{ verifier: string; nonce: string }>>>;
  try {
    resumed = await env.OAUTH_PROVIDER.finishUpstream<{ verifier: string; nonce: string }>(request);
  } catch {
    return errorPage("ログインの有効期限が切れたか、別のブラウザーで開かれました。");
  }
  const { request: authReq, data, headers } = resumed;
  const current = new URL(request.url);
  if (current.searchParams.get("error")) {
    return withHeaders(errorPage("Wagaya ID でのログインが完了しませんでした。"), headers);
  }

  let issuer: string;
  let subject: string;
  let name: string | undefined;
  try {
    const config = await wagayaConfig(env);
    const callback = new URL(`${publicOrigin(env, request)}${CALLBACK_PATH}`);
    callback.search = current.search;
    const tokens = await oidc.authorizationCodeGrant(config, callback, {
      pkceCodeVerifier: data.verifier,
      expectedState: current.searchParams.get("state") ?? undefined,
      expectedNonce: data.nonce,
      idTokenExpected: true,
    });
    const claims = tokens.claims();
    if (!claims) throw new Error("ID token missing");
    issuer = claims.iss;
    subject = claims.sub;
    name = typeof claims.name === "string" ? claims.name : undefined;
    if (!name) {
      const info = await oidc.fetchUserInfo(config, tokens.access_token, claims.sub).catch(() => undefined);
      name = typeof info?.name === "string" ? info.name : undefined;
    }
  } catch (e) {
    console.error("wagaya callback failed", (e as Error).name, (e as Error).message);
    return withHeaders(errorPage("ログインを完了できませんでした。"), headers);
  }

  const found = await worldStub(env).resolveIdentity(issuer, subject);
  if (!found.ok) return withHeaders(errorPage("現在ログインできません。", 503), headers);
  if (found.result) return complete(env, authReq, found.result, issuer, headers);
  return onboardingPage(env, authReq, { issuer, subject, name }, undefined, headers);
}
