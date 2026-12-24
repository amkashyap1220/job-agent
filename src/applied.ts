/** What Alex has already applied to, including applications the agent did not send. */
import { getApp, log, type AppRow, type JobRow } from "./db";
import type { Env } from "./env";
import { fingerprint, norm, now } from "./util";

export const NO_ROLE = "Position not named in the email";
interface Known { id: number; status: string; by_hand: number; company: string; title: string; role: string }

const split = (print: string) => { const i = print.indexOf("|"); return { company: print.slice(0, i), role: print.slice(i + 1) }; };
async function atCompany(env: Env, company: string, exceptJob = 0): Promise<Known[]> {
  const { results } = await env.DB.prepare(`SELECT a.id, a.status, a.by_hand, j.company, j.title, j.fingerprint FROM applications a JOIN jobs j ON j.id = a.job_id
    WHERE substr(j.fingerprint, 1, ?1) = ?2 AND j.id != ?3 AND a.status != 'withdrawn' ORDER BY a.id`).bind(company.length + 1, `${company}|`, exceptJob).all<Known & { fingerprint: string }>();
  return results.map((r) => ({ ...r, role: split(r.fingerprint).role }));
}
/** "Software Engineer" and "Software Engineer, Billing": one title holds every word of the other */
const alike = (a: string, b: string) => { const x = new Set(a.split(" ")), y = new Set(b.split(" ")); return [...x].every((w) => y.has(w)) || [...y].every((w) => x.has(w)); };

/** "Beta" and "Beta Trading": emails often shorten a company's name. It may still be another company, so this is only ever a question. */
const shortened = (a: string, b: string) => a !== b && Boolean(a && b) && (a.startsWith(`${b} `) || b.startsWith(`${a} `));
async function nearCompany(env: Env, company: string, role: string, exceptJob = 0): Promise<Known[]> {
  if (!company || !role) return [];
  const { results } = await env.DB.prepare(`SELECT a.id, a.status, a.by_hand, j.company, j.title, j.fingerprint FROM applications a JOIN jobs j ON j.id = a.job_id
    WHERE j.id != ? AND a.status != 'withdrawn' ORDER BY a.id`).bind(exceptJob).all<Known & { fingerprint: string }>();
  return results.map((r) => ({ ...r, ...split(r.fingerprint), company: r.company, short: split(r.fingerprint).company })).filter((r) => shortened(r.short, company) && r.role === role);
}

/** Why this job looks already applied to, or null. Alex can still say it is a different job. */
export async function alreadyApplied(env: Env, job: JobRow): Promise<string | null> {
  const { company, role } = split(job.fingerprint);
  const known = company ? await atCompany(env, company, job.id) : [];
  if (known.some((k) => k.role === role)) return "You already have an application for this title at this company";
  // Titles in emails are often shortened or missing, so those are compared more loosely
  const near = known.find((k) => k.by_hand && (!k.role || alike(k.role, role)));
  if (near) return `You may have applied to this already: ${near.role ? `“${near.title}”` : "an application whose position was not named"} at this company`;
  const [other] = await nearCompany(env, company, role, job.id);
  return other ? `You may have applied to this already: “${other.title}” at ${other.company}` : null;
}

export interface Match { app: AppRow | null; exact: boolean; sure: boolean; several: boolean }
/** Finds the application an email is about from the company and position it names */
export async function findApplied(env: Env, company: string, role: string): Promise<Match> {
  const print = split(fingerprint(company, role)), known = print.company ? await atCompany(env, print.company) : [];
  const exact = known.filter((k) => print.role && k.role === print.role);
  const pool = exact.length ? exact : known.filter((k) => !print.role || !k.role || alike(k.role, print.role));
  if (!pool.length) {
    const near = await nearCompany(env, print.company, print.role);
    return { app: near.length === 1 ? await getApp(env, near[0]!.id) : null, exact: false, sure: false, several: near.length > 1 };
  }
  const one = pool.length === 1 ? pool[0]! : null;
  return { app: one && await getApp(env, one.id), exact: exact.length === 1, sure: Boolean(one) && (exact.length === 1 || !print.role || !one!.role), several: pool.length > 1 };
}

/** Records an application that shows up in email */
export async function addApplied(env: Env, a: { company: string; role: string; status: string; at: number; url: string; note: string }, actor = "agent"): Promise<AppRow | null> {
  const print = fingerprint(a.company, a.role);
  // A job on the list of recommendations brings its description along. Otherwise the company and title are the job's ID, so two emails
  // about one application can't add it twice.
  const listed = await env.DB.prepare("SELECT id FROM jobs WHERE fingerprint = ? AND kind != 'email' AND id NOT IN (SELECT job_id FROM applications) ORDER BY description IS NULL, id LIMIT 1").bind(print).first<{ id: number }>();
  if (listed) await env.DB.prepare("UPDATE jobs SET status = 'applying', reason = NULL WHERE id = ?").bind(listed.id).run();
  else await env.DB.prepare(`INSERT INTO jobs (kind, external_id, company, title, url, fingerprint, status, found_at) VALUES ('email', ?1, ?2, ?3, ?4, ?1, 'applying', ?5) ON CONFLICT DO NOTHING`)
    .bind(print, a.company, a.role || NO_ROLE, a.url, now()).run();
  const job = listed ?? (await env.DB.prepare("SELECT id FROM jobs WHERE kind = 'email' AND external_id = ?").bind(print).first<{ id: number }>())!;
  const row = await env.DB.prepare(`INSERT INTO applications (job_id, status, by_hand, submitted_at, created_at, updated_at) VALUES (?1, ?2, 1, ?3, ?3, ?4) ON CONFLICT DO NOTHING RETURNING id`)
    .bind(job.id, a.status, a.at, now()).first<{ id: number }>();
  if (!row) return env.DB.prepare("SELECT * FROM applications WHERE job_id = ?").bind(job.id).first<AppRow>();
  const event = (from: string | null, to: string, note: string) => env.DB.prepare("INSERT INTO application_events (application_id, from_status, to_status, note, at) VALUES (?, ?, ?, ?, ?)").bind(row.id, from, to, note, a.at);
  await env.DB.batch([
    event(null, "submitted", a.status === "submitted" ? a.note : "You applied on or before this day"),
    ...(a.status === "submitted" ? [] : [event("submitted", a.status, a.note)]),
    // The same job, found by the agent but not applied to yet
    env.DB.prepare("UPDATE jobs SET status = 'duplicate', reason = 'You already applied to this yourself' WHERE fingerprint = ? AND status IN ('new', 'scoring', 'recommended', 'saved', 'needs_description', 'low_match')").bind(print),
  ]);
  await log(env, "added an application you sent yourself", `${a.role || NO_ROLE} at ${a.company}`, { applicationId: row.id, actor });
  return getApp(env, row.id);
}

/** Alex applied to a job on the list. Returns the application's ID. */
export async function recordApplied(env: Env, job: JobRow, actor: string): Promise<number> {
  const t = now();
  await env.DB.prepare("INSERT INTO applications (job_id, status, by_hand, submitted_at, created_at, updated_at) VALUES (?1, 'submitted', 1, ?2, ?2, ?2) ON CONFLICT DO NOTHING").bind(job.id, t).run();
  const { id } = (await env.DB.prepare("SELECT id FROM applications WHERE job_id = ?").bind(job.id).first<{ id: number }>())!;
  await env.DB.batch([
    env.DB.prepare("UPDATE jobs SET status = 'applying', reason = NULL WHERE id = ?").bind(job.id),
    env.DB.prepare("INSERT INTO application_events (application_id, to_status, note, at) SELECT ?1, 'submitted', 'You marked it as applied', ?2 WHERE NOT EXISTS (SELECT 1 FROM application_events WHERE application_id = ?1)").bind(id, t),
  ]);
  await log(env, "recorded an application", `${job.title} at ${job.company}`, { applicationId: id, actor });
  return id;
}

/** An email named the position that an earlier one left out */
export async function nameRole(env: Env, app: AppRow, company: string, role: string) {
  if (!norm(role)) return;
  const print = fingerprint(company, role);
  await env.DB.prepare("UPDATE OR IGNORE jobs SET title = ?1, external_id = ?2, fingerprint = ?2 WHERE id = ?3 AND kind = 'email' AND title = ?4").bind(role, print, app.job_id, NO_ROLE).run();
}

const STAGES = ["stale", "submitted", "assessment", "interview", "offer", "rejected"];
/** Alex says two entries are one application. The one found in email goes, and its emails and history move over. */
export async function mergeApplied(env: Env, from: AppRow, into: AppRow, actor: string): Promise<string | null> {
  const job = (await env.DB.prepare("SELECT kind, company, title FROM jobs WHERE id = ?").bind(from.job_id).first<{ kind: string; company: string; title: string }>())!;
  if (from.id === into.id || job.kind !== "email") return "Only an application that was found in your email can be joined to another";
  const later = STAGES.indexOf(from.status) > STAGES.indexOf(into.status);
  const first = Math.min(from.submitted_at ?? Infinity, into.submitted_at ?? Infinity);
  await log(env, "joined two entries for one application", `${job.title} at ${job.company}`, { applicationId: into.id, actor });
  await env.DB.batch([
    env.DB.prepare("UPDATE emails SET application_id = ? WHERE application_id = ?").bind(into.id, from.id),
    env.DB.prepare("UPDATE action_items SET application_id = ? WHERE application_id = ?").bind(into.id, from.id),
    env.DB.prepare("UPDATE events SET application_id = ? WHERE application_id = ?").bind(into.id, from.id),
    env.DB.prepare("UPDATE OR IGNORE contacts SET application_id = ? WHERE application_id = ?").bind(into.id, from.id),
    env.DB.prepare("UPDATE application_events SET application_id = ? WHERE application_id = ? AND to_status != 'submitted'").bind(into.id, from.id),
    env.DB.prepare("UPDATE applications SET status = ?, submitted_at = ?, updated_at = ? WHERE id = ?").bind(later ? from.status : into.status, Number.isFinite(first) ? first : null, now(), into.id),
    env.DB.prepare("DELETE FROM applications WHERE id = ?").bind(from.id),
    env.DB.prepare("DELETE FROM jobs WHERE id = ? AND kind = 'email'").bind(from.job_id),
  ]);
  return null;
}
