/**
 * Cloudflare Access verification for the operator console (/console).
 *
 * Access sits in front of the path and authenticates the operator; the Worker
 * still verifies the `Cf-Access-Jwt-Assertion` JWT itself (signature against
 * the team's JWKS, issuer, audience = the Access application's AUD tag,
 * expiry), so the console stays closed if Access is misconfigured or the
 * Worker is reached another way (e.g. workers.dev). Missing configuration
 * fails closed.
 */
import { type JWTPayload, createRemoteJWKSet, jwtVerify } from "jose";
import type { Env } from "./env.js";

export interface AccessIdentity {
  email?: string;
  sub: string;
}

const jwksByTeam = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function teamOrigin(domain: string): string | undefined {
  const host = domain.replace(/^https:\/\//, "").replace(/\/+$/, "");
  return /^[a-z0-9-]+\.cloudflareaccess\.com$/i.test(host) ? `https://${host}` : undefined;
}

export type AccessResult = { ok: true; identity: AccessIdentity } | { ok: false; reason: "not_configured" | "missing" | "invalid" };

export async function verifyAccess(request: Request, env: Env): Promise<AccessResult> {
  const issuer = env.ACCESS_TEAM_DOMAIN ? teamOrigin(env.ACCESS_TEAM_DOMAIN) : undefined;
  if (!issuer || !env.ACCESS_AUD) return { ok: false, reason: "not_configured" };
  const token = request.headers.get("cf-access-jwt-assertion");
  if (!token) return { ok: false, reason: "missing" };
  let jwks = jwksByTeam.get(issuer);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
    jwksByTeam.set(issuer, jwks);
  }
  try {
    const { payload } = await jwtVerify<JWTPayload & { email?: string }>(token, jwks, {
      issuer,
      audience: env.ACCESS_AUD,
      algorithms: ["RS256"],
    });
    if (!payload.sub) return { ok: false, reason: "invalid" };
    return { ok: true, identity: { sub: payload.sub, email: typeof payload.email === "string" ? payload.email : undefined } };
  } catch {
    return { ok: false, reason: "invalid" };
  }
}
