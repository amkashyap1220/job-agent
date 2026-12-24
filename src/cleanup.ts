/** Clears what was kept about a job once it is over, and leaves a small record: company, title, dates and outcome. Gmail is never touched. */
import { log, moveApp } from "./db";
import type { Env } from "./env";
import { DAY, now } from "./util";

export const QUIET_DAYS = 45;

/** The last thing that happened: an email either way, or a change of status */
const LAST = `MAX(COALESCE(a.submitted_at, a.created_at), COALESCE((SELECT MAX(received_at) FROM emails e WHERE e.application_id = a.id), 0), COALESCE((SELECT MAX(at) FROM application_events v WHERE v.application_id = a.id), 0))`;

export async function cleanUp(env: Env): Promise<string | null> {
  // Until every email is in, a job can look quieter than it is
  const reading = await env.DB.prepare("SELECT 1 FROM emails WHERE (kind = 'unread' AND created_at > ?) OR again = 1 LIMIT 1").bind(now() - 3 * DAY).first();
  if (reading || !await env.DB.prepare("SELECT 1 FROM mail_sync WHERE sent > 0 AND behind = 0").first()) return null;
  const t = now();
  const { results } = await env.DB.prepare(`SELECT a.id, a.status, j.company, j.title, ${LAST} AS last FROM applications a JOIN jobs j ON j.id = a.job_id
    WHERE a.cleared_at IS NULL AND a.keep = 0 AND a.status != 'offer' AND (a.status = 'rejected' OR ${LAST} < ?1)
      AND NOT EXISTS (SELECT 1 FROM events e WHERE e.application_id = a.id AND e.status = 'open' AND MAX(COALESCE(e.ends_at, 0), COALESCE(e.due_at, 0)) > ?2)`).bind(t - QUIET_DAYS * DAY, t).all<{ id: number; status: string; company: string; title: string }>();
  for (const a of results) {
    if (a.status !== "rejected" && a.status !== "withdrawn") await moveApp(env, a.id, a.status, "stale", `Nothing happened for ${QUIET_DAYS} days`);
    await clear(env, a.id);
    await log(env, "cleared the details of a finished job", `${a.title} at ${a.company}`, { applicationId: a.id });
  }
  // Recommendations nobody acted on
  const old = await env.DB.prepare("UPDATE jobs SET status = 'closed', reason = 'More than 45 days old', description = NULL, assessment = NULL WHERE found_at < ? AND status IN ('new', 'recommended', 'needs_description', 'low_match', 'filtered', 'dismissed', 'duplicate') AND id NOT IN (SELECT job_id FROM applications)").bind(t - QUIET_DAYS * DAY).run();
  // Emails about no known application, such as a recruiter's first contact
  await env.DB.prepare("UPDATE emails SET body = NULL, summary = NULL, suggested_reply = NULL, subject = '', sender = '', recipient = '', needs_reply = 0 WHERE application_id IS NULL AND received_at < ? AND subject != '' AND kind != 'unread'").bind(t - QUIET_DAYS * DAY).run();
  return results.length || old.meta.changes ? `Cleared ${results.length} finished jobs and ${old.meta.changes} old recommendations` : null;
}

async function clear(env: Env, id: number) {
  const run = (sql: string) => env.DB.prepare(sql).bind(id);
  await env.DB.batch([
    // The rows stay, so the emails aren't read again and still count in the charts
    run("UPDATE emails SET body = NULL, summary = NULL, suggested_reply = NULL, subject = '', sender = '', recipient = '', needs_reply = 0 WHERE application_id = ?"),
    run("DELETE FROM contacts WHERE application_id = ?"),
    run("DELETE FROM action_items WHERE application_id = ?"),
    run("UPDATE events SET link = '', evidence = '' WHERE application_id = ?"),
    run("UPDATE application_events SET note = NULL WHERE application_id = ?"),
    run("UPDATE jobs SET description = NULL, assessment = NULL WHERE id = (SELECT job_id FROM applications WHERE id = ?)"),
    run("UPDATE applications SET notes = '', cleared_at = unixepoch() * 1000 WHERE id = ?"),
  ]);
}

/** Alex says a cleared job is not over: its emails are collected from Gmail again */
export const bringBack = (env: Env, id: number) => env.DB.batch([
  env.DB.prepare("UPDATE applications SET cleared_at = NULL WHERE id = ?").bind(id),
  env.DB.prepare("UPDATE emails SET again = 1 WHERE application_id = ?").bind(id),
  env.DB.prepare("UPDATE tasks SET next_at = 0 WHERE name = 'email'"),
]);
