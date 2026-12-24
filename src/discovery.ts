import { z } from "zod";
import { alreadyApplied, NO_ROLE } from "./applied";
import { settlePerson } from "./contacts";
import { canVisit, findBoard } from "./career";
import { getJob, getProfile, getSettings, log, type JobRow } from "./db";
import type { Env } from "./env";
import { ruledOut, scoreInput, titleMatches } from "./matching";
import { think, type Work } from "./queue";
import type { Settings } from "./schema";
import { BOARD_SITES, parseBoardUrl, SITEWIDE, SOURCES, type Board, type FoundJob, type SourceKind } from "./sources";
import { DAY, errorText, fingerprint, norm, now, startOfDay } from "./util";

interface SourceRow { id: number; kind: SourceKind; token: string; company: string; last_ok_at?: number | null }

const nameFrom = (token: string) => token.split("/")[0]!.split(".")[0]!.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

export async function addSource(env: Env, board: Board, company: string | undefined, foundBy: "user" | "agent"): Promise<number | null> {
  const row = await env.DB.prepare("INSERT INTO sources (kind, token, company, found_by, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id")
    .bind(board.kind, board.token, company || nameFrom(board.token), foundBy, now()).first<{ id: number }>();
  return row?.id ?? null;
}

/** Saves jobs whose title fits. Returns how many are new. */
export async function saveJobs(env: Env, source: SourceRow, found: FoundJob[], s: Settings): Promise<number> {
  const sitewide = SITEWIDE.includes(source.kind);
  let fits = found.filter((j) => titleMatches(j.title, s));
  // A job already on the list, from the employer's own site or another one, is not listed twice
  if (sitewide) {
    const have = new Set((await env.DB.prepare("SELECT DISTINCT fingerprint FROM jobs").all<{ fingerprint: string }>()).results.map((r) => r.fingerprint));
    fits = fits.filter((j) => { const print = fingerprint(j.company ?? "", j.title); return !have.has(print) && have.add(print); });
  }
  let added = 0;
  for (let i = 0; i < fits.length; i += 50) {
    const results = await env.DB.batch(fits.slice(i, i + 50).map((j) => {
      const company = j.company ?? source.company;
      const reason = ruledOut({ company, title: j.title, location: j.location, remote: j.remote === null ? null : Number(j.remote), salary_max: j.salaryMax }, s);
      return env.DB.prepare(`INSERT INTO jobs (source_id, kind, external_id, company, title, location, remote, salary_min, salary_max, url, description, fingerprint, status, reason, found_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
        .bind(source.id, source.kind, j.externalId, company, j.title, j.location, j.remote === null ? null : Number(j.remote), j.salaryMin, j.salaryMax, j.url, j.description, fingerprint(company, j.title), reason ? "filtered" : j.lead ? "needs_description" : "new", reason ?? (j.lead ? LEAD : null), now());
    }));
    added += results.reduce((n, r) => n + r.meta.changes, 0);
  }
  // Jobs that have left the site are closed. An empty list is more likely a hiccup than a hiring freeze.
  if (found.length && !sitewide) {
    const live = new Set(found.map((j) => j.externalId));
    const ours = await env.DB.prepare("SELECT id, external_id FROM jobs WHERE source_id = ? AND status IN ('new', 'scoring', 'recommended', 'low_match')").bind(source.id).all<{ id: number; external_id: string }>();
    const gone = ours.results.filter((j) => !live.has(j.external_id));
    for (let i = 0; i < gone.length; i += 50) await env.DB.batch(gone.slice(i, i + 50).map((j) => env.DB.prepare("UPDATE jobs SET status = 'closed', reason = 'No longer on the career site' WHERE id = ?").bind(j.id)));
  }
  if (added && !sitewide) await env.DB.prepare(`UPDATE jobs SET status = 'duplicate', reason = 'Also listed on the employer''s own site' WHERE kind IN ('alert', ${SITEWIDE.map((k) => `'${k}'`).join(", ")}) AND status IN ('new', 'needs_description', 'recommended', 'low_match')
    AND fingerprint IN (SELECT fingerprint FROM jobs WHERE source_id = ? AND status IN ('new', 'scoring', 'recommended'))`).bind(source.id).run();
  return added;
}
/** How many jobs a day Claude looks up on the employer's own site */
const LEADS_PER_DAY = 40;
const LEAD = "Not scored: the site gives only a short summary";

export async function discover(env: Env): Promise<string> {
  const s = await getSettings(env);
  if (!s.titles.length) return "No target job titles are set";
  const { results } = await env.DB.prepare("SELECT id, kind, token, company, last_ok_at FROM sources WHERE enabled = 1 ORDER BY last_ok_at").all<SourceRow>();
  let added = 0, failed = 0;
  const wide: string[] = [];
  for (const source of results) {
    if ((source.last_ok_at ?? 0) > now() - (SOURCES[source.kind].every ?? 0)) continue;
    try {
      const found = await SOURCES[source.kind].list(source.token, s);
      added += await saveJobs(env, source, found, s);
      // Tells a site with no fitting jobs from one that stopped answering properly
      if (SITEWIDE.includes(source.kind)) wide.push(`${source.company}: ${found.filter((j) => titleMatches(j.title, s)).length} of ${found.length} titles fit`);
      await env.DB.prepare("UPDATE sources SET last_ok_at = ?, last_error = NULL WHERE id = ?").bind(now(), source.id).run();
    } catch (e) {
      failed++;
      await env.DB.prepare("UPDATE sources SET last_error = ? WHERE id = ?").bind(errorText(e), source.id).run();
      await log(env, "could not read a job site", `${source.company}: ${errorText(e)}`, { level: "warn" });
    }
  }
  return `Read ${results.length - failed} of ${results.length} sites, found ${added} new jobs${wide.length ? ` (${wide.join(", ")})` : ""}`;
}

/** Hands new jobs to Claude for scoring, up to the daily limit */
export async function queueScoring(env: Env): Promise<number> {
  const [s, profile] = await Promise.all([getSettings(env), getProfile(env)]);
  if (!profile?.confirmed) return 0;
  const today = await env.DB.prepare("SELECT COUNT(*) AS n FROM thinking WHERE kind = 'score' AND created_at >= ?").bind(startOfDay(s.timezone)).first<{ n: number }>();
  const { results } = await env.DB.prepare("SELECT * FROM jobs WHERE status = 'new' ORDER BY priority DESC, found_at DESC, id DESC LIMIT ?").bind(Math.max(0, s.maxScoredPerDay - today!.n)).all<JobRow>();
  await queueLeads(env);
  let queued = 0;
  for (const job of results) {
    const repeat = job.priority ? null : await alreadyApplied(env, job);
    if (repeat) { await env.DB.prepare("UPDATE jobs SET status = 'duplicate', reason = ? WHERE id = ?").bind(repeat, job.id).run(); continue; }
    if (!job.description) {
      const src = job.source_id ? await env.DB.prepare("SELECT token FROM sources WHERE id = ?").bind(job.source_id).first<{ token: string }>() : null;
      const describe = SOURCES[job.kind as SourceKind]?.describe;
      try { job.description = src && describe ? await describe(src.token, job.external_id) : null; }
      catch (e) { await log(env, "could not read a job post", `${job.title} at ${job.company}: ${errorText(e)}`, { level: "warn" }); }
      if (!job.description) {
        await env.DB.prepare("UPDATE jobs SET status = 'needs_description', reason = 'Paste the job description to have it scored' WHERE id = ?").bind(job.id).run();
        continue;
      }
      await env.DB.prepare("UPDATE jobs SET description = ? WHERE id = ?").bind(job.description, job.id).run();
    }
    await env.DB.prepare("UPDATE jobs SET status = 'scoring' WHERE id = ? AND status = 'new'").bind(job.id).run();
    await think(env, "score", job.id, scoreInput(job, profile.value, s));
    queued++;
  }
  return queued;
}

const findJob = async (env: Env, b: Board): Promise<FoundJob | undefined> => SOURCES[b.kind].one?.(b.token, b.jobId!) ??
  (await SOURCES[b.kind].list(b.token, await getSettings(env))).find((x) => x.externalId === `${b.token}/${b.jobId}`);

/** Adds one job by hand. Known career sites supply the details; for the rest Alex pastes them. */
export async function addJob(env: Env, j: { url: string; company: string; title: string; location: string; description: string }): Promise<JobRow> {
  const board = parseBoardUrl(j.url) ?? (canVisit(j.url) ? await findBoard(j.url).catch(() => null) : null);
  let kind = "manual", externalId = j.url.split(/[?#]/)[0]!, found: FoundJob | undefined, company = j.company;
  if (board?.jobId) {
    const existing = await env.DB.prepare("SELECT id FROM jobs WHERE kind = ? AND external_id = ?").bind(board.kind, `${board.token}/${board.jobId}`).first<{ id: number }>();
    if (existing) return (await getJob(env, existing.id))!;
    found = await findJob(env, board).catch(() => undefined);
    if (found) {
      kind = board.kind; externalId = found.externalId;
      company ||= (await env.DB.prepare("SELECT company FROM sources WHERE kind = ? AND token = ?").bind(board.kind, board.token).first<{ company: string }>())?.company ?? nameFrom(board.token);
    }
  }
  if (found) {
    const same = await env.DB.prepare("SELECT id FROM jobs WHERE kind = ? AND external_id = ?").bind(kind, externalId).first<{ id: number }>();
    if (same) return (await getJob(env, same.id))!;
  }
  const title = found?.title ?? j.title;
  if (!title || !company) throw new UserError("Enter the company and the job title. They could not be read from the link.");
  const description = found?.description || j.description || null;
  await env.DB.prepare(`INSERT INTO jobs (kind, external_id, company, title, location, remote, salary_min, salary_max, url, description, fingerprint, status, reason, priority, found_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?) ON CONFLICT DO NOTHING`)
    .bind(kind, externalId, company, title, found?.location ?? j.location, found?.remote == null ? null : Number(found.remote), found?.salaryMin ?? null, found?.salaryMax ?? null, found?.url ?? j.url, description, fingerprint(company, title),
      description ? "new" : "needs_description", description ? null : "Paste the job description to have it scored", now()).run();
  return (await env.DB.prepare("SELECT * FROM jobs WHERE kind = ? AND external_id = ?").bind(kind, externalId).first<JobRow>())!;
}
export class UserError extends Error {}

/** A job named in an alert email. The link is kept for Alex to open: the agent never visits LinkedIn. */
export async function addLead(env: Env, lead: { title: string; company: string; location: string; url: string }): Promise<boolean> {
  const s = await getSettings(env);
  if (!lead.title || !lead.company || !titleMatches(lead.title, s)) return false;
  const print = fingerprint(lead.company, lead.title);
  if (await env.DB.prepare("SELECT 1 FROM jobs WHERE fingerprint = ?").bind(print).first()) return false;
  const reason = ruledOut({ company: lead.company, title: lead.title, location: lead.location, remote: null, salary_max: null }, s);
  const linkedin = lead.url.match(/linkedin\.com\/(?:comm\/)?jobs\/view\/(\d+)/)?.[1];
  const url = linkedin ? `https://www.linkedin.com/jobs/view/${linkedin}` : lead.url;
  const res = await env.DB.prepare(`INSERT INTO jobs (kind, external_id, company, title, location, url, fingerprint, status, reason, found_at) VALUES ('alert', ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
    .bind(linkedin ? `linkedin/${linkedin}` : print, lead.company, lead.title, lead.location, url, print, reason ? "filtered" : "needs_description", reason ?? "From a job alert", now()).run();
  return res.meta.changes > 0;
}

const LOOKING = "Looking for this job on the employer's own site";
/** Jobs whose description is missing, from an alert, a LinkedIn link or an email about an application: Claude searches the web for the employer's own post */
export async function queueLeads(env: Env): Promise<number> {
  const s = await getSettings(env);
  const today = await env.DB.prepare("SELECT COUNT(*) AS n FROM thinking WHERE kind = 'boards' AND ref LIKE 'job:%' AND created_at >= ?").bind(startOfDay(s.timezone)).first<{ n: number }>();
  const { results } = await env.DB.prepare(`SELECT * FROM jobs WHERE ((kind IN ('alert', 'manual', 'dice') AND status = 'needs_description')
      OR (status = 'applying' AND description IS NULL AND title != ?1 AND id IN (SELECT job_id FROM applications WHERE status IN ('submitted', 'assessment', 'interview', 'offer'))))
    AND NOT EXISTS (SELECT 1 FROM thinking t WHERE t.kind = 'boards' AND t.ref = 'job:' || jobs.id) ORDER BY status = 'applying' DESC, priority DESC, found_at DESC LIMIT ?2`).bind(NO_ROLE, Math.max(0, LEADS_PER_DAY - today!.n)).all<JobRow>();
  for (const j of results) {
    await think(env, "boards", `job:${j.id}`, { job: { title: j.title, company: j.company, location: j.location } });
    if (j.status !== "applying") await env.DB.prepare("UPDATE jobs SET reason = ? WHERE id = ?").bind(LOOKING, j.id).run();
  }
  return results.length;
}

/** Moves a lead to the employer's own post, if one of the addresses really is that job at that company */
async function settleLead(env: Env, id: number, urls: string[]) {
  const job = await getJob(env, id);
  const applied = job?.status === "applying";
  if (!job || job.description && applied || !(applied || (["alert", "manual", "dice"].includes(job.kind) && job.status === "needs_description"))) return;
  const firm = fingerprint(job.company, "").replace("|", "").replace(/ /g, "");
  for (const url of urls.slice(0, 5)) {
    const board = parseBoardUrl(url) ?? (canVisit(url) ? await findBoard(url).catch(() => null) : null);
    if (!board?.jobId) continue;
    const named = [nameFrom(board.token), new URL(url).hostname.split(".").slice(-2, -1)[0]!].map((n) => norm(n).replace(/ /g, ""));
    if (!firm || !named.some((n) => n.length > 2 && (n.includes(firm) || firm.includes(n)))) continue;
    const found = await findJob(env, board).catch(() => undefined);
    if (!found || norm(found.title) !== norm(job.title)) continue;
    if (applied) {
      const description = found.description ?? await SOURCES[board.kind].describe?.(board.token, found.externalId).catch(() => null) ?? null;
      if (description) await describeApplied(env, job, description, { url: found.url, location: found.location || job.location });
      return;
    }
    const same = await env.DB.prepare("SELECT id FROM jobs WHERE kind = ? AND external_id = ?").bind(board.kind, found.externalId).first();
    if (same) { await env.DB.prepare("UPDATE jobs SET status = 'duplicate', reason = 'Already on the list from the employer''s own site' WHERE id = ?").bind(id).run(); return; }
    const s = await getSettings(env), location = found.location || job.location;
    const out = job.priority ? null : ruledOut({ company: job.company, title: job.title, location, remote: found.remote === null ? null : Number(found.remote), salary_max: found.salaryMax }, s);
    await env.DB.prepare("UPDATE jobs SET kind = ?, external_id = ?, url = ?, location = ?, remote = ?, salary_min = ?, salary_max = ?, description = ?, status = ?, reason = ? WHERE id = ?")
      .bind(board.kind, found.externalId, found.url, location, found.remote === null ? null : Number(found.remote), found.salaryMin, found.salaryMax, found.description, out ? "filtered" : "new", out, id).run();
    // Score it soon instead of at the next search
    await env.DB.prepare("UPDATE tasks SET next_at = 0 WHERE name = 'discovery'").run();
    await log(env, "found a job on the employer's own site", `${job.title} at ${job.company}`);
    return;
  }
  if (!applied) await env.DB.prepare("UPDATE jobs SET reason = 'Not found on the employer''s own site' WHERE id = ?").bind(id).run();
}

/** Keeps the job post of an application, and has Claude list its requirements */
export async function describeApplied(env: Env, job: JobRow, description: string, more: { url?: string; location?: string } = {}) {
  await env.DB.prepare("UPDATE jobs SET description = ?, url = COALESCE(?, url), location = COALESCE(?, location), assessment = NULL WHERE id = ?").bind(description, more.url ?? null, more.location ?? null, job.id).run();
  const [s, profile] = await Promise.all([getSettings(env), getProfile(env)]);
  if (profile?.confirmed) await think(env, "score", job.id, scoreInput({ ...job, description }, profile.value, s));
}

/** Once a day, Claude looks for more employers that use a career site the agent can read */
export async function queueBoardSearch(env: Env): Promise<string> {
  const s = await getSettings(env);
  if (!s.findBoards || !s.titles.length) return "Finding new career sites is off, or no job titles are set";
  await think(env, "boards", new Date().toISOString().slice(0, 10), { titles: s.titles, locations: s.remote === "remote_only" ? ["Remote"] : s.locations, sites: BOARD_SITES });
  return "Asked Claude to look for more career sites";
}

const Boards = z.object({ urls: z.array(z.string()).max(60).describe("Full addresses of the job posts, career pages or profile found") });
export const boardsWork: Work<typeof Boards> = {
  instructions: `If the input has a person, search the web for that person's LinkedIn profile, with their name, company and title. Judge by the search results alone and do not open LinkedIn. Return the linkedin.com/in/ address of the profile that fits both the name and the company, or an empty list if none does.
Otherwise use web search to find current job posts for the given titles and locations, only on the listed sites (search with site:). Try a few different searches.
If the input has a job instead, find that one job on the employer's own career site or the site it takes applications on (such as Greenhouse, Lever, Ashby or Workday), not on LinkedIn, Indeed or another list of jobs. Return the address of that exact post, or an empty list if you can't find it.
Return the addresses you actually found in search results. Never make up an address.`,
  schema: Boards,
  async apply(env, ref, { urls }) {
    if (ref.startsWith("person:")) return await settlePerson(env, Number(ref.slice(7)), urls);
    if (ref.startsWith("job:")) return await settleLead(env, Number(ref.slice(4)), urls);
    const s = await getSettings(env);
    const boards = new Map(urls.flatMap((u) => { const b = parseBoardUrl(u); return b ? [[`${b.kind}/${b.token.toLowerCase()}`, b] as const] : []; }));
    let added = 0;
    for (const board of [...boards.values()].slice(0, 25)) {
      if (await env.DB.prepare("SELECT 1 FROM sources WHERE kind = ? AND token = ?").bind(board.kind, board.token).first()) continue;
      // Only keep it if the site answers and has a job with a fitting title right now
      const jobs = await SOURCES[board.kind].list(board.token, s).catch(() => []);
      if (!jobs.some((j) => titleMatches(j.title, s))) continue;
      const company = nameFrom(board.token);
      if (s.excludeCompanies.some((c) => norm(c) === norm(company))) continue;
      const id = await addSource(env, board, company, "agent");
      if (id) { added++; await saveJobs(env, { id, kind: board.kind, token: board.token, company }, jobs, s); }
    }
    await log(env, "looked for career sites", `Added ${added}`);
  },
};
export const BOARD_SEARCH_EVERY = DAY;
