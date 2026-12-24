/** Interviews, calls and assessments named in email, with the sentence that says so */
import { z } from "zod";
import { addAction, getSettings, log, type AppRow } from "./db";
import type { Env } from "./env";
import { moment } from "./time";
import { MINUTE, now, quoted } from "./util";

const LOCAL = "as YYYY-MM-DDTHH:MM on the clock of timezone, or an empty string";
export const Schedule = z.array(z.object({
  type: z.enum(["fixed", "window", "cancelled", "finished"]).describe("fixed: a date and time are set. window: the candidate can do it at any time before a deadline, such as an online assessment. cancelled: it was called off. finished: the candidate has done it."),
  what: z.enum(["interview", "call", "assessment", "other"]),
  eventId: z.number().int().nullable().describe("The id from events if this confirms, moves, cancels or finishes one of them. Otherwise null."),
  start: z.string().describe(`fixed: when it starts, ${LOCAL}`),
  end: z.string().describe(`fixed: when it ends, ${LOCAL}`),
  opens: z.string().describe(`window: the first moment it can be done, ${LOCAL}`),
  due: z.string().describe(`window: the deadline, ${LOCAL}. For "within 7 days", count from receivedAt. For a day without a time, use 23:59.`),
  timezone: z.string().describe("IANA name, such as America/Chicago, for the zone the email uses. UTC for times that end in Z. If the email names no zone, the timezone of the input."),
  minutes: z.number().int().min(5).max(1440).nullable().describe("How long it takes, or null if the email doesn't say"),
  link: z.string().describe("The address to join or start it, copied from the email, or empty"),
  evidence: z.string().describe("The sentence or invitation line that gives the date, copied exactly"),
})).max(6).default([]).describe("Every interview, call, test or deadline this email sets, changes or cancels for the candidate. Leave out times that are only proposed, and dates of the application or the job itself. Empty if there are none.");

export interface EventRow {
  id: number; what: string; title: string; application_id: number | null; email_id: string | null; thread_id: string; fixed: number; starts_at: number | null; ends_at: number | null;
  opens_at: number | null; due_at: number | null; minutes: number; link: string; invite: string | null; evidence: string; status: string; calendar_id: string | null; calendar_own: number; not_same: string; dirty: number; created_at: number;
}
const NAME: Record<string, string> = { interview: "Interview", call: "Call", assessment: "Assessment", other: "Appointment" };
const LENGTH: Record<string, number> = { interview: 60, call: 30, assessment: 90, other: 60 };
const senderName = (from: string) => from.replace(/<.*/, "").replace(/"/g, "").trim() || from;

interface Email { id: string; thread_id: string; subject: string; received_at: number; invite: string | null }
/** seen: the events Claude could choose from. One that is not among them was added while this email was waiting. */
export async function saveSchedule(env: Env, email: Email, app: AppRow | null, items: z.infer<typeof Schedule>, source: string, from: string, seen: Set<number>) {
  if (!items.length || (app && ["rejected", "withdrawn"].includes(app.status))) return;
  const { timezone } = await getSettings(env), t = now();
  const company = app ? (await env.DB.prepare("SELECT company FROM jobs WHERE id = ?").bind(app.job_id).first<{ company: string }>())!.company : senderName(from);
  for (const i of items) {
    const at = (local: string) => (local ? moment(local, i.timezone || timezone) : null);
    const start = at(i.start), due = at(i.due);
    const old = await findEvent(env, email, app, i, seen, start, due);
    // Testing sites often use http links that count clicks. Only Alex opens them.
    const link = /^https?:\/\/\S+$/.test(i.link) && source.includes(i.link) ? i.link : "";
    // An email older than the one that set the date can only add a link that was missing
    if (old?.newer) {
      if (link && !old.link && old.status === "open") { await env.DB.prepare("UPDATE events SET link = ?, dirty = 1 WHERE id = ?").bind(link, old.id).run(); await due_(env); }
      continue;
    }
    if (!quoted(i.evidence, source) || (i.type === "fixed" && !start) || (i.type === "window" && !due)) {
      if (i.type !== "finished" && email.received_at > t - 30 * 86_400_000) await addAction(env, { kind: "date_check", title: `Check the date in “${email.subject}”`, detail: "The agent could not read a date in this email with certainty, so it is not on your schedule.", emailId: email.id, ...(app ? { applicationId: app.id } : {}), payload: { url: `https://mail.google.com/mail/u/0/#all/${email.thread_id}` }, dedupe: `date:${email.id}` });
      continue;
    }
    if (i.type === "cancelled" || i.type === "finished") {
      if (old && old.status === "open") {
        await env.DB.prepare("UPDATE events SET status = ?, dirty = 1, updated_at = ? WHERE id = ?").bind(i.type === "cancelled" ? "cancelled" : "done", t, old.id).run();
        await log(env, `${i.type} on your schedule`, old.title, app ? { applicationId: app.id } : {});
      }
      continue;
    }
    const fixed = i.type === "fixed", minutes = i.minutes ?? old?.minutes ?? LENGTH[i.what]!;
    const end = fixed ? (at(i.end) ?? 0) > start! ? at(i.end)! : start! + minutes * MINUTE : null;
    if (old) {
      const moved = fixed ? old.starts_at !== start || old.ends_at !== end || !old.fixed : Boolean(old.fixed) || !near(old.due_at, due);
      if (old.status !== "open") continue;
      if (!moved) { await env.DB.prepare("UPDATE events SET link = CASE WHEN ?1 != '' THEN ?1 ELSE link END, invite = COALESCE(?2, invite), application_id = COALESCE(application_id, ?3), dirty = 1 WHERE id = ?4").bind(link, email.invite, app?.id ?? null, old.id).run(); await due_(env); continue; }
      // A window keeps its chosen time if that is still before the new deadline
      const keep = !fixed && old.ends_at !== null && old.ends_at <= due!;
      await env.DB.prepare(`UPDATE events SET fixed = ?, starts_at = ?, ends_at = ?, opens_at = ?, due_at = ?, minutes = ?, link = CASE WHEN ?7 != '' THEN ?7 ELSE link END, evidence = ?, email_id = ?, invite = COALESCE(?, invite), updated_at = ?,
        calendar_id = CASE WHEN calendar_own = 0 AND ?12 = 0 THEN NULL ELSE calendar_id END, calendar_own = CASE WHEN ?12 = 0 THEN 1 ELSE calendar_own END, dirty = 1 WHERE id = ?13`)
        .bind(Number(fixed), fixed ? start : keep ? old.starts_at : null, fixed ? end : keep ? old.ends_at : null, at(i.opens), due, minutes, link, i.evidence, email.id, email.invite, t, Number(keep), old.id).run();
      await log(env, "a date changed on your schedule", old.title, app ? { applicationId: app.id } : {});
    } else {
      const past = (fixed ? end! : due!) < t, title = `${NAME[i.what]}: ${company}`;
      await env.DB.prepare(`INSERT INTO events (what, title, application_id, email_id, thread_id, fixed, starts_at, ends_at, opens_at, due_at, minutes, link, invite, evidence, status, dirty, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(i.what, title, app?.id ?? null, email.id, email.thread_id, Number(fixed), start, end, at(i.opens), due, minutes, link, email.invite, i.evidence, past ? "done" : "open", Number(!past), t, t).run();
      if (!past) await log(env, "added to your schedule", title, app ? { applicationId: app.id } : {});
    }
    await due_(env);
  }
}
/** Has the calendar brought up to date within a minute */
const due_ = (env: Env) => env.DB.prepare("UPDATE tasks SET next_at = 0 WHERE name = 'calendar'").run();

/** Two emails about one deadline can differ by a few minutes, for example when one counts from the moment it was sent */
const near = (a: number | null, b: number | null) => a !== null && b !== null && Math.abs(a - b) <= 10 * MINUTE;

/**
 * One test is often announced twice: by the employer, and by the testing site, which doesn't name the employer.
 * Two dates of one kind at the same moment are one event, unless they belong to two different applications.
 */
export async function mergeSame(env: Env) {
  const { results } = await env.DB.prepare("SELECT * FROM events WHERE status = 'open' ORDER BY application_id IS NULL, id").all<EventRow>();
  const kept: EventRow[] = [];
  for (const e of results) {
    const k = kept.find((o) => o.what === e.what && o.fixed === e.fixed && (e.fixed ? near(o.starts_at, e.starts_at) : near(o.due_at, e.due_at)) && (e.application_id === null || e.application_id === o.application_id));
    if (!k) { kept.push(e); continue; }
    const placed = (x: EventRow) => x.calendar_id !== null, move = placed(e) && !placed(k);
    // The testing site's own email has the link that starts the test
    const link = e.application_id === null && e.link ? e.link : k.link || e.link;
    Object.assign(k, { link, ...(move ? { calendar_id: e.calendar_id } : {}) });
    await env.DB.batch([
      env.DB.prepare(`UPDATE events SET link = ?, invite = COALESCE(invite, ?), dirty = 1${move ? ", calendar_id = ?, calendar_own = ?, starts_at = ?, ends_at = ?" : ""} WHERE id = ?`).bind(link, e.invite, ...(move ? [e.calendar_id, e.calendar_own, e.starts_at, e.ends_at] : []), k.id),
      // Its email belongs to the same application, so its text and people are collected too
      env.DB.prepare("UPDATE emails SET application_id = ?1, again = 1 WHERE id = ?2 AND application_id IS NULL AND ?1 IS NOT NULL").bind(k.application_id, e.email_id),
      // Both on the calendar already: the next lines of the calendar run take the second one off
      !move && placed(e) && e.calendar_own ? env.DB.prepare("UPDATE events SET status = 'cancelled', dirty = 1 WHERE id = ?").bind(e.id) : env.DB.prepare("DELETE FROM events WHERE id = ?").bind(e.id),
    ]);
    await log(env, "joined two dates for one event", `${e.title} and ${k.title}`, k.application_id ? { applicationId: k.application_id } : {});
  }
}

async function findEvent(env: Env, email: Email, app: AppRow | null, i: z.infer<typeof Schedule>[number], seen: Set<number>, start: number | null, due: number | null): Promise<(EventRow & { newer: boolean }) | null> {
  const { results } = await env.DB.prepare("SELECT e.*, m.received_at AS told_at FROM events e LEFT JOIN emails m ON m.id = e.email_id WHERE e.thread_id = ?1 OR (e.application_id = ?2 AND ?2 IS NOT NULL) OR e.id = ?3 OR (e.invite = ?4 AND ?4 IS NOT NULL) ORDER BY e.id DESC")
    .bind(email.thread_id, app?.id ?? null, i.eventId !== null && seen.has(i.eventId) ? i.eventId : -1, email.invite).all<EventRow & { told_at: number | null }>();
  const same = results.filter((e) => e.what === i.what);
  const hit = results.find((e) => e.id === i.eventId && seen.has(e.id))
    ?? results.find((e) => (start !== null && e.fixed && e.starts_at === start) || (i.type === "window" && !e.fixed && e.what === i.what && near(e.due_at, due)))
    ?? results.find((e) => email.invite && e.invite === email.invite)
    // Not on Claude's list, because it was added while this email was waiting. Two dates in one email are two events.
    ?? same.find((e) => e.status === "open" && !seen.has(e.id) && e.email_id !== email.id);
  return hit ? { ...hit, newer: (hit.told_at ?? 0) > email.received_at } : null;
}
