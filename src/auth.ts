/**
 * Who is asking. Cloudflare Access shows the login page and signs a token;
 * this checks the token again, so a mistake in the Access setup shows nobody
 * anything. Anything missing or wrong means no.
 */
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { Env } from "./env";

const keySets = new Map<string, JWTVerifyGetKey>();

export type Who = { kind: "owner"; email: string } | { kind: "agent" };

export async function whoIsAsking(request: Request, env: Env, keys?: JWTVerifyGetKey): Promise<Who | null> {
  const allowed = env.ALLOWED_EMAIL?.trim().toLowerCase();
  if (!allowed) return null;

  const host = new URL(request.url).hostname;
  if (env.DEV_LOGIN && (host === "localhost" || host === "127.0.0.1")) return env.DEV_LOGIN.toLowerCase() === allowed ? { kind: "owner", email: allowed } : null;

  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  const issuer = env.ACCESS_TEAM_DOMAIN?.replace(/\/$/, "");
  if (!token || !issuer || !env.ACCESS_AUD) return null;
  try {
    if (!keys) {
      keys = keySets.get(issuer) ?? createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
      keySets.set(issuer, keys);
    }
    const { payload } = await jwtVerify(token, keys, { issuer, audience: env.ACCESS_AUD, algorithms: ["RS256"] });
    if (typeof payload.email === "string" && payload.email.toLowerCase() === allowed) return { kind: "owner", email: allowed };
    // A service token has no email. It may only use /jobs/agent/ (src/index.ts).
    if (env.AGENT_CLIENT_ID && !payload.email && payload.common_name === env.AGENT_CLIENT_ID) return { kind: "agent" };
    return null;
  } catch {
    return null;
  }
}

/** Changes must come from the dashboard itself, not from another site's page */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin");
  return request.headers.get("X-Job-Agent") === "1" && (!origin || origin === new URL(request.url).origin);
}
