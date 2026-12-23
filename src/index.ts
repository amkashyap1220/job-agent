/**
 * Entry point: https://alexanderk.dev/jobs
 * Nothing is served, not even the dashboard's own files, before the login check.
 */
import { handleApi } from "./api";
import { sameOrigin, whoIsAsking } from "./auth";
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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      const who = await whoIsAsking(request, env);
      if (!who) return guarded(new Response("Not signed in", { status: 403 }));

      if (url.pathname.startsWith("/jobs/agent/")) {
        if (who.kind !== "agent" && !(request.method === "GET" || sameOrigin(request))) return guarded(new Response("Not allowed", { status: 403 }));
        return guarded(await handleAgent(request, env, url.pathname.slice("/jobs/agent".length)));
      }
      if (who.kind !== "owner") return guarded(new Response("Not allowed", { status: 403 }));

      if (url.pathname === "/jobs") return guarded(new Response(null, { status: 308, headers: { Location: "/jobs/" } }));
      if (url.pathname.startsWith("/jobs/api/")) {
        if (request.method !== "GET" && !sameOrigin(request)) return guarded(new Response("Not allowed", { status: 403 }));
        return guarded(await handleApi(request, env, who.email));
      }
      return guarded(await env.ASSETS.fetch(request));
    } catch (e) {
      console.error(url.pathname, errorText(e));
      return guarded(Response.json({ error: "Something went wrong" }, { status: 500 }));
    }
  },
  async scheduled(_event, env) {
    await tick(env);
  },
} satisfies ExportedHandler<Env>;
