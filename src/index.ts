/**
 * Two entry points (src/auth.ts says who may use which):
 *   Dashboard   alexanderk.dev/private/jobs/, called by the website's Worker after the PIN check
 *   default     alexanderk.dev/jobs/, public: the scheduled Claude task's door, and a redirect
 */
import { WorkerEntrypoint } from "cloudflare:workers";
import { handleApi } from "./api";
import { isAgent, isLocal, sameOrigin } from "./auth";
import { log } from "./db";
import type { Env } from "./env";
import { claim, describeWork, finish } from "./thinking";
import { tick } from "./tick";
import { errorText } from "./util";

const HEADERS = {
  "Cache-Control": "private, no-store",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "Strict-Transport-Security": "max-age=31536000",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "X-Robots-Tag": "noindex, nofollow",
};
const guarded = (res: Response) => {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(HEADERS)) out.headers.set(k, v);
  return out;
};

/** The only door for the scheduled Claude task: take work, read a resume, send answers */
async function handleAgent(request: Request, env: Env, path: string): Promise<Response> {
  if (request.method === "POST" && path === "/work") {
    const work = await claim(env, 5);
    await log(env, "the scheduled Claude task checked in", work.length ? `Took ${work.length} pieces of work` : "Nothing to do");
    return Response.json({ work: work.map(describeWork) });
  }
  const file = path.match(/^\/work\/(\d+)\/file$/);
  if (request.method === "GET" && file) {
    const row = await env.DB.prepare("SELECT input FROM thinking WHERE id = ? AND kind = 'profile' AND status = 'claimed'").bind(Number(file[1])).first<{ input: string }>();
    const pdf = row && await env.FILES.get((JSON.parse(row.input) as { r2Key: string }).r2Key);
    return pdf ? new Response(pdf.body, { headers: { "Content-Type": "application/pdf" } }) : Response.json({ error: "Not found" }, { status: 404 });
  }
  const answer = path.match(/^\/work\/(\d+)$/);
  if (request.method === "POST" && answer) {
    const problem = await finish(env, Number(answer[1]), await request.json().catch(() => null));
    return problem ? Response.json({ error: problem }, { status: 422 }) : Response.json({ ok: true });
  }
  return Response.json({ error: "Not found" }, { status: 404 });
}

/** Runs a handler with the security headers on, and never shows an error's details */
async function safely(request: Request, work: () => Promise<Response>): Promise<Response> {
  try { return guarded(await work()); } catch (e) {
    console.error(new URL(request.url).pathname, errorText(e));
    return guarded(Response.json({ error: "Something went wrong" }, { status: 500 }));
  }
}

async function dashboard(request: Request, env: Env): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path === "/private/jobs") return new Response(null, { status: 308, headers: { Location: "/private/jobs/" } });
  if (path.startsWith("/private/jobs/api/")) {
    if (request.method !== "GET" && !sameOrigin(request)) return new Response("Not allowed", { status: 403 });
    return handleApi(request, env, "Alex");
  }
  return env.ASSETS.fetch(request);
}

export class Dashboard extends WorkerEntrypoint<Env> {
  override fetch(request: Request) { return safely(request, () => dashboard(request, this.env)); }
}

export default {
  fetch: (request, env) => safely(request, async () => {
    const path = new URL(request.url).pathname;
    if (path.startsWith("/jobs/agent/")) return (await isAgent(request, env)) ? handleAgent(request, env, path.slice("/jobs/agent".length)) : new Response("Not allowed", { status: 403 });
    if (isLocal(request, env)) return dashboard(request, env);
    return new Response(null, { status: 302, headers: { Location: "/private/jobs/" } });
  }),
  async scheduled(_event, env) {
    await tick(env);
  },
} satisfies ExportedHandler<Env>;
