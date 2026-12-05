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
 *  4. Resolve or create a game account for the verified (iss, sub).
 *
 * Wagaya ID tokens never leave this module: MCP clients receive only gateway
 * tokens, and props carry only the account id.
 */
import type { AuthRequest } from "@cloudflare/workers-oauth-provider";
import * as oidc from "openid-client";
import { type Env, worldStub } from "./env.js";
import { escapeHtml, page } from "./html.js";

export const GAME_SCOPES = ["game:play"];
export const CALLBACK_PATH = "/oauth/callback";
const UPSTREAM_SCOPE = "openid";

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

/**
 * Why a consent / upstream transaction was refused, for the operator log and
 * an actionable message. The library's descriptions carry no secrets (no
 * handle, cookie or token values).
 */
export function transactionFailure(e: unknown, step: "consent" | "callback"): { log: string; message: string } {
  const description = e instanceof Error ? String((e as Error & { description?: string }).description ?? e.message) : String(e);
  const log = `${step} rejected: ${description}`.slice(0, 300);
  if (/not started in this browser|different browser session/i.test(description))
    return { log, message: "この接続は別のブラウザー（またはプライベートウィンドウ）で始められたか、Cookie が届きませんでした。AI クライアントから接続を始めたのと同じブラウザーで開いてください。" };
  if (/expired or was already used/i.test(description))
    return { log, message: "この画面の有効期限（10 分）が切れたか、すでに一度送信されています。" };
  return { log, message: step === "consent" ? "フォームの有効期限が切れました。" : "ログインの有効期限が切れたか、別のブラウザーで開かれました。" };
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
  // Disable both buttons after the first submit: the consent transaction is
  // single-use, so a double click would show an "expired" error.
  const guard = `document.querySelectorAll("form").forEach((f) => f.addEventListener("submit", () => {
    document.querySelectorAll("button").forEach((b) => { b.disabled = true; });
  }));`;
  return withHeaders(page("MCP Quest に接続", body, 200, guard), headers);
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
  if (mode === "deny") {
    try {
      const denied = await env.OAUTH_PROVIDER.denyConsent(request, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    } catch (e) {
      const f = transactionFailure(e, "consent");
      console.warn(f.log);
      return errorPage(f.message);
    }
  }

  if (mode !== "wagaya") return errorPage("接続を最初からやり直してください。");

  let approved: Awaited<ReturnType<Env["OAUTH_PROVIDER"]["approveConsent"]>>;
  try {
    approved = await env.OAUTH_PROVIDER.approveConsent(request, handle, { scope: GAME_SCOPES });
  } catch (e) {
    const f = transactionFailure(e, "consent");
    console.warn(f.log);
    return errorPage(f.message);
  }
  const authReq = approved.request;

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

export async function handleCallback(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") return new Response("method not allowed", { status: 405 });
  let resumed: Awaited<ReturnType<typeof env.OAUTH_PROVIDER.finishUpstream<{ verifier: string; nonce: string }>>>;
  try {
    resumed = await env.OAUTH_PROVIDER.finishUpstream<{ verifier: string; nonce: string }>(request);
  } catch (e) {
    const f = transactionFailure(e, "callback");
    console.warn(f.log);
    return errorPage(f.message);
  }
  const { request: authReq, data, headers } = resumed;
  const current = new URL(request.url);
  if (current.searchParams.get("error")) {
    return withHeaders(errorPage("Wagaya ID でのログインが完了しませんでした。"), headers);
  }

  let issuer: string;
  let subject: string;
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
  } catch (e) {
    console.error("wagaya callback failed", (e as Error).name, (e as Error).message);
    return withHeaders(errorPage("ログインを完了できませんでした。"), headers);
  }

  const account = await worldStub(env).getOrCreateAccount({ issuer, subject });
  if (!account.ok || !account.result) return withHeaders(errorPage("現在ログインできません。", 503), headers);
  return complete(env, authReq, account.result.account_id, issuer, headers);
}
