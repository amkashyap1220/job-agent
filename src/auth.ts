/**
 * Who may ask. There are two doors:
 *   - The dashboard: only through the website's Worker, which checks the PIN and
 *     then calls the Dashboard entrypoint (src/index.ts). No public address reaches it.
 *   - /jobs/agent/: public, for the scheduled Claude task, which sends a key.
 */
import type { Env } from "./env";

const digest = async (text: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));

/** The scheduled Claude task's key. A missing or short key in the settings means nobody gets in. */
export async function isAgent(request: Request, env: Env): Promise<boolean> {
  const sent = request.headers.get("X-Agent-Key"), key = env.AGENT_KEY?.trim();
  if (!sent || !key || key.length < 32) return false;
  const [a, b] = await Promise.all([digest(sent), digest(key)]);
  return a.every((byte, i) => byte === b[i]);   // comparing hashes: how far it matched says nothing about the key
}

/** Local development without the website in front. Honored only on localhost. */
export const isLocal = (request: Request, env: Env) => env.DEV_LOGIN === "yes" && ["localhost", "127.0.0.1"].includes(new URL(request.url).hostname);

/** Changes must come from the dashboard itself, not from another site's page */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin");
  return request.headers.get("X-Job-Agent") === "1" && (!origin || origin === new URL(request.url).origin);
}
