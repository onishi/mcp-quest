import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { verifyAccess } from "../../apps/game/src/access.js";
import type { Env } from "../../apps/game/src/env.js";

const TEAM = "mcpquest-test.cloudflareaccess.com";
const ISSUER = `https://${TEAM}`;
const AUD = "test-aud-tag";

const { privateKey, publicKey } = await generateKeyPair("RS256");
const other = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };

const env = (over: Partial<Env> = {}) => ({ ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ...over }) as Env;

async function token(opts: { key?: CryptoKey; iss?: string; aud?: string; exp?: string | number; sub?: string } = {}) {
  return new SignJWT({ email: "ops@example.com" })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(opts.iss ?? ISSUER)
    .setAudience(opts.aud ?? AUD)
    .setSubject(opts.sub ?? "user-1")
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? "5m")
    .sign(opts.key ?? privateKey);
}

const req = (jwt?: string) => new Request("https://mcp-quest.example/console", { headers: jwt ? { "cf-access-jwt-assertion": jwt } : {} });

beforeAll(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url === `${ISSUER}/cdn-cgi/access/certs`) return Response.json({ keys: [jwk] });
      return new Response("not found", { status: 404 });
    }),
  );
});
afterAll(() => vi.unstubAllGlobals());

describe("operator console Cloudflare Access gate", () => {
  it("accepts a valid Access JWT and exposes the operator identity", async () => {
    const res = await verifyAccess(req(await token()), env());
    expect(res).toEqual({ ok: true, identity: { sub: "user-1", email: "ops@example.com" } });
  });

  it("fails closed when Access is not configured", async () => {
    const jwt = await token();
    expect(await verifyAccess(req(jwt), env({ ACCESS_AUD: undefined }))).toEqual({ ok: false, reason: "not_configured" });
    expect(await verifyAccess(req(jwt), env({ ACCESS_TEAM_DOMAIN: undefined }))).toEqual({ ok: false, reason: "not_configured" });
    // only *.cloudflareaccess.com team domains are trusted as JWKS sources
    expect(await verifyAccess(req(jwt), env({ ACCESS_TEAM_DOMAIN: "evil.example.com" }))).toEqual({ ok: false, reason: "not_configured" });
  });

  it("rejects requests without the Access header", async () => {
    expect(await verifyAccess(req(), env())).toEqual({ ok: false, reason: "missing" });
  });

  it("rejects wrong audience, wrong issuer, expired, foreign-signed and malformed tokens", async () => {
    const bad = [
      await token({ aud: "another-app" }),
      await token({ iss: "https://other.cloudflareaccess.com" }),
      await token({ exp: Math.floor(Date.now() / 1000) - 60 }),
      await token({ key: other.privateKey }),
      "not-a-jwt",
    ];
    for (const jwt of bad) expect(await verifyAccess(req(jwt), env())).toEqual({ ok: false, reason: "invalid" });
  });
});
