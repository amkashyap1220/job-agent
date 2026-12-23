/**
 * Finds the job system behind a company's own career page. Many large
 * employers show their jobs on their own address but take applications on
 * Workday or another site the agent knows, and link to it from there.
 */
import { mustAllow, parseBoardUrl, type Board } from "./sources";
import { decodeEntities } from "./util";

/** Sites that forbid bots, or that only repeat other people's jobs */
const NEVER = /(^|\.)(linkedin|indeed|glassdoor|ziprecruiter|monster|dice)\.com$/i;
const KNOWN = /https?:\/\/[\w.-]*(?:greenhouse\.io|lever\.co|ashbyhq\.com|smartrecruiters\.com|recruitee\.com|myworkdayjobs\.com)\/[^\s"'<>\\)]*/gi;

export const canVisit = (address: string) => { const u = URL.canParse(address) ? new URL(address) : null; return Boolean(u && u.protocol === "https:" && !u.port && u.hostname.includes(".") && !/^[\d.]+$|^\[|\.(local|internal)$/.test(u.hostname) && !NEVER.test(u.hostname)); };

async function read(address: string): Promise<{ url: string; html: string }> {
  let url = address;
  // Redirects are followed by hand, so each step gets the same checks
  for (let i = 0; i < 5; i++) {
    if (!canVisit(url)) throw new Error(URL.canParse(url) && NEVER.test(new URL(url).hostname) ? "that site forbids bots" : "it is not a public https page");
    const u = new URL(url);
    await mustAllow(u.origin, u.pathname + u.search);
    const res = await fetch(url, { redirect: "manual", headers: { Accept: "text/html", "User-Agent": "job-agent" }, signal: AbortSignal.timeout(20_000) });
    const to = res.status >= 300 && res.status < 400 && res.headers.get("Location");
    if (to) { await res.body?.cancel(); url = new URL(to, url).href; if (parseBoardUrl(url)) return { url, html: url }; continue; }
    if (!res.ok) { await res.body?.cancel(); throw new Error(`${u.hostname} answered ${res.status}`); }
    return { url, html: (await res.text()).slice(0, 5_000_000) };
  }
  throw new Error("The page keeps redirecting");
}
/** Addresses inside a page's data are often written as https:\/\/ or https:\u002F\u002F */
const plain = (html: string) => decodeEntities(html.replace(/\\u002f/gi, "/").replace(/\\u0026/gi, "&").replace(/\\\//g, "/"));
const boardsIn = (text: string) => (text.match(KNOWN) ?? []).flatMap((u) => { const b = parseBoardUrl(u); return b ? [b] : []; });

/** The board a page leads to most often. For a page about one job, that job too. */
function choose(found: Board[]): Board | null {
  const tally = new Map<string, Board[]>();
  for (const b of found) { const k = `${b.kind}/${b.token.toLowerCase()}`; tally.set(k, [...(tally.get(k) ?? []), b]); }
  const best = [...tally.values()].sort((a, b) => b.length - a.length)[0];
  if (!best) return null;
  const jobs = new Set(best.map((b) => b.jobId).filter(Boolean));
  return { kind: best[0]!.kind, token: best[0]!.token, ...(jobs.size === 1 ? { jobId: [...jobs][0]! } : {}) };
}

export async function findBoard(address: string): Promise<Board | null> {
  const direct = parseBoardUrl(address);
  if (direct) return direct;
  const first = await read(address), html = plain(first.html), here = choose(boardsIn(html));
  if (here) return here;
  // The front page often has no jobs on it, so look at the pages that list them
  const origin = new URL(first.url).origin;
  const links = [...html.matchAll(/href=["']([^"'#]+)["']/gi)].flatMap(([, h]) => { try { const u = new URL(h!, first.url); return u.origin === origin && /search|\bjobs?\b|openings|vacanc|positions|opportunit/i.test(u.pathname) && !/\.(css|js|png|jpe?g|svg|ico|pdf|xml)$/i.test(u.pathname) ? [u.href] : []; } catch { return []; } });
  const order = (u: string) => (/search-?results|search-?jobs|job-?search/i.test(u) ? 0 : /\/jobs?\//i.test(u) ? 1 : 2);
  for (const link of [...new Set(links)].sort((a, b) => order(a) - order(b)).slice(0, 5)) {
    const page = await read(link).catch(() => null), hit = page && choose(boardsIn(plain(page.html)));
    if (hit) return { kind: hit.kind, token: hit.token };
  }
  return null;
}
