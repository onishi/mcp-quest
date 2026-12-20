/**
 * Post-deploy smoke test for a running game Worker (staging, production or
 * wrangler dev). Checks everything that does not need a human login:
 *
 *   - health, public page and /api/world (overview only, no private data)
 *   - the MCP endpoint rejects missing and forged tokens with 401
 *   - OAuth metadata (protected resource + authorization server)
 *   - consent page → "Wagaya ID でログイン" redirects to the Wagaya ID
 *     authorize endpoint with our client_id, callback, PKCE S256, state, nonce
 *   - consent "deny" returns access_denied to the client
 *   - the upstream callback rejects requests without a valid state
 *   - the operator console and the legacy admin API are closed to anonymous
 *     requests
 *
 * It writes nothing to the game DB. It registers one OAuth client through
 * dynamic client registration (the same thing every MCP client does on
 * connect); set SMOKE_NO_REGISTER=1 to skip the consent checks and that
 * registration.
 *
 *   BASE_URL=https://mcp-quest-game.wagaya.workers.dev npx tsx scripts/smoke.ts
 *   BASE_URL=https://mcp-quest.wagaya.org npx tsx scripts/smoke.ts
 *
 * Optional: EXPECT_ISSUER (default https://auth.wagaya.org/api/auth),
 * EXPECT_CLIENT_ID (assert the exact Wagaya ID client id).
 */

const BASE = (process.env.BASE_URL ?? "http://127.0.0.1:8787").replace(/\/+$/, "");
const ISSUER = process.env.EXPECT_ISSUER ?? "https://auth.wagaya.org/api/auth";
const CLIENT_ID = process.env.EXPECT_CLIENT_ID;
const REDIRECT = "http://localhost:9999/callback";
const MCP = `${BASE}/mcp`;

type Check = { name: string; ok: boolean; detail?: string };
const results: Check[] = [];

function check(name: string, ok: boolean, detail?: string) {
  results.push({ name, ok, detail });
  console.log(`${ok ? "ok  " : "FAIL"}  ${name}${detail && !ok ? `\n      ${detail}` : ""}`);
}

async function step(name: string, fn: () => Promise<void>) {
  try {
    await fn();
  } catch (e) {
    check(name, false, (e as Error).message);
  }
}

const b64url = (buf: ArrayBuffer | Uint8Array) => Buffer.from(buf as Uint8Array).toString("base64url");
const get = (path: string, init: RequestInit = {}) => fetch(`${BASE}${path}`, { redirect: "manual", ...init });
const cookiesOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

async function publicSurface() {
  await step("healthz", async () => {
    const res = await get("/healthz");
    check("GET /healthz → 200", res.status === 200, `status ${res.status}`);
  });

  await step("public page", async () => {
    const res = await get("/");
    const html = await res.text();
    check("GET / → 200 with how-to-play and the MCP URL", res.status === 200 && html.includes("遊び方") && html.includes(MCP), `status ${res.status}`);
    check("GET / does not link the operator console", !html.includes("/console"));
    check("GET / links the encyclopedia", html.includes('href="/lore"'));
    check("GET / links the inventions", html.includes('href="/inventions"'));
  });

  await step("encyclopedia", async () => {
    const res = await get("/lore");
    const html = await res.text();
    check("GET /lore → 200 with entries", res.status === 200 && html.includes("百科事典") && html.includes("<h2>"), `status ${res.status}`);
    check("GET /lore shows no fact ids", !html.includes("fact_"));
  });

  await step("inventions", async () => {
    const res = await get("/inventions");
    const html = await res.text();
    check("GET /inventions → 200", res.status === 200 && html.includes("発明史"), `status ${res.status}`);
    check("GET /inventions shows no request ids", !html.includes("frq_"));
  });

  await step("api/world", async () => {
    const res = await get("/api/world");
    const body = (await res.json()) as Record<string, unknown>;
    check("GET /api/world → 200", res.status === 200, `status ${res.status}`);
    check("/api/world has only world, stats and events", JSON.stringify(Object.keys(body).sort()) === '["events","stats","world"]', `keys ${Object.keys(body)}`);
    check("/api/world events are plain texts", Array.isArray(body.events) && (body.events as unknown[]).every((e) => typeof e === "string"), "events");
  });
}

async function mcpAuth() {
  await step("mcp without token", async () => {
    const res = await get("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const www = res.headers.get("www-authenticate") ?? "";
    check("POST /mcp without token → 401", res.status === 401, `status ${res.status}`);
    check("401 points to the protected resource metadata", /resource_metadata=/.test(www), `www-authenticate: ${www}`);
  });

  await step("mcp with forged token", async () => {
    const res = await get("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer smoke:forged:token" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    check("POST /mcp with a forged token → 401", res.status === 401, `status ${res.status}`);
  });
}

async function metadata() {
  await step("protected resource metadata", async () => {
    const res = await get("/.well-known/oauth-protected-resource/mcp");
    const m = (await res.json()) as { resource?: string; authorization_servers?: string[]; scopes_supported?: string[] };
    check("protected resource metadata → 200", res.status === 200, `status ${res.status}`);
    check("resource is this server's /mcp", m.resource === MCP, `resource ${m.resource}`);
    check("authorization server is this server", (m.authorization_servers ?? []).some((s) => s.replace(/\/+$/, "") === BASE), `servers ${m.authorization_servers}`);
  });

  await step("authorization server metadata", async () => {
    const res = await get("/.well-known/oauth-authorization-server");
    const m = (await res.json()) as Record<string, unknown>;
    check("authorization server metadata → 200", res.status === 200, `status ${res.status}`);
    check("issuer is this server", String(m.issuer).replace(/\/+$/, "") === BASE, `issuer ${m.issuer}`);
    check("PKCE S256 is supported", (m.code_challenge_methods_supported as string[] | undefined)?.includes("S256") === true);
    check("scope game:play is advertised", (m.scopes_supported as string[] | undefined)?.includes("game:play") === true, `scopes ${m.scopes_supported}`);
    check("dynamic client registration is available", typeof m.registration_endpoint === "string");
  });
}

async function startConsent(clientId: string) {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const q = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    state: "smoke-state",
    scope: "game:play",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: MCP,
  });
  const res = await get(`/authorize?${q}`);
  const html = await res.text();
  const handle = /name="handle" value="([^"]+)"/.exec(html)?.[1];
  return { res, html, handle, cookie: cookiesOf(res), url: `/authorize?${q}` };
}

async function submitConsent(c: { url: string; cookie: string; handle?: string }, mode: string) {
  return get(c.url, {
    method: "POST",
    headers: { cookie: c.cookie, "content-type": "application/x-www-form-urlencoded", origin: BASE },
    body: new URLSearchParams({ handle: c.handle ?? "", mode }),
  });
}

async function consentFlow() {
  if (process.env.SMOKE_NO_REGISTER === "1") {
    console.log("skip  consent checks (SMOKE_NO_REGISTER=1)");
    return;
  }
  let clientId = "";
  await step("dynamic client registration", async () => {
    const res = await get("/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "mcp-quest smoke", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", grant_types: ["authorization_code"], response_types: ["code"] }),
    });
    const body = (await res.json()) as { client_id?: string };
    clientId = body.client_id ?? "";
    check("POST /register → client_id", res.ok && !!clientId, `status ${res.status}`);
  });
  if (!clientId) return;

  await step("consent → Wagaya ID", async () => {
    const c = await startConsent(clientId);
    check("GET /authorize → consent page", c.res.status === 200 && !!c.handle, `status ${c.res.status}`);
    const res = await submitConsent(c, "wagaya");
    const loc = res.headers.get("location") ?? "";
    check("consent → 302 to Wagaya ID", res.status === 302 && loc.startsWith(`${ISSUER}/`), `status ${res.status} location ${loc.slice(0, 120)}`);
    if (!loc) return;
    const u = new URL(loc);
    const p = u.searchParams;
    check("upstream client_id is set", !!p.get("client_id") && (!CLIENT_ID || p.get("client_id") === CLIENT_ID), `client_id ${p.get("client_id")}`);
    check("upstream redirect_uri is this server's /oauth/callback", p.get("redirect_uri") === `${BASE}/oauth/callback`, `redirect_uri ${p.get("redirect_uri")}`);
    check("upstream uses PKCE S256", p.get("code_challenge_method") === "S256" && !!p.get("code_challenge"));
    check("upstream has state and nonce", !!p.get("state") && !!p.get("nonce"));
    check("upstream scope includes openid", (p.get("scope") ?? "").split(" ").includes("openid"), `scope ${p.get("scope")}`);
    // the client's own state/redirect must not leak upstream
    check("client redirect_uri is not sent upstream", !loc.includes(encodeURIComponent(REDIRECT)));

    await step("callback without valid state", async () => {
      const cb = await get(`/oauth/callback?code=smoke&state=${encodeURIComponent(p.get("state") ?? "")}-tampered`, { headers: { cookie: cookiesOf(res) } });
      check("callback with a tampered state is rejected", cb.status >= 400 && !cb.headers.get("location"), `status ${cb.status}`);
    });
  });

  await step("consent → deny", async () => {
    const c = await startConsent(clientId);
    const res = await submitConsent(c, "deny");
    const loc = res.headers.get("location") ?? "";
    check("deny → access_denied to the client", res.status === 302 && loc.startsWith(REDIRECT) && new URL(loc).searchParams.get("error") === "access_denied", `status ${res.status} location ${loc}`);
  });

  await step("unregistered redirect_uri", async () => {
    const q = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: "https://evil.example/cb", state: "x", code_challenge: "x".repeat(43), code_challenge_method: "S256" });
    const res = await get(`/authorize?${q}`);
    check("authorize with an unregistered redirect_uri does not redirect there", !(res.headers.get("location") ?? "").startsWith("https://evil.example"), `status ${res.status}`);
  });
}

async function closedSurfaces() {
  await step("console", async () => {
    for (const path of ["/console", "/console/accounts", "/console/play"]) {
      const res = await get(path, { headers: { "cf-access-jwt-assertion": "smoke.forged.jwt" } });
      const loc = res.headers.get("location") ?? "";
      const closed = res.status === 404 || res.status === 403 || (res.status === 302 && /\.cloudflareaccess\.com\//.test(loc));
      check(`GET ${path} is closed to anonymous requests`, closed, `status ${res.status} location ${loc.slice(0, 80)}`);
    }
    const post = await get("/console/accounts/acc_smoke/suspend", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: BASE, "sec-fetch-site": "same-origin" },
      body: "reason=smoke",
    });
    check("POST console operation is closed to anonymous requests", post.status !== 303 && post.status !== 200, `status ${post.status}`);
  });

  await step("legacy admin API", async () => {
    const res = await get("/admin/accounts");
    check("GET /admin/accounts without token → 401", res.status === 401, `status ${res.status}`);
  });
}

console.log(`smoke: ${BASE}`);
await publicSurface();
await mcpAuth();
await metadata();
await consentFlow();
await closedSurfaces();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
console.log("Not covered here (needs a human login): Wagaya ID sign-in, token exchange, MCP tool calls.");
if (failed.length) process.exit(1);

export {};
