/**
 * Google Calendar: interviews at their time, assessments at a free time before the deadline.
 * Alex's own entries are never changed, and nothing is added if it is already there.
 */
import { addAction, getSettings, log } from "./db";
import type { Env } from "./env";
import { google } from "./gmail";
import { mergeSame, type EventRow } from "./schedule";
import { dateIn, pickSlot } from "./time";
import { DAY, MINUTE, norm, now } from "./util";

export class CalendarError extends Error { constructor(message: string, readonly url?: string) { super(message); } }

interface Entry {
  id: string; status?: string; iCalUID?: string; summary?: string; description?: string; location?: string; hangoutLink?: string; transparency?: string; eventType?: string;
  start?: { dateTime?: string; date?: string }; end?: { dateTime?: string; date?: string };
  organizer?: { email?: string; displayName?: string }; attendees?: { self?: boolean; responseStatus?: string; email?: string; displayName?: string }[]; extendedProperties?: { private?: Record<string, string> };
}
type Known = EventRow & { company: string | null; people: string | null };
const API = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const HOME = "https://alexanderk.dev/private/jobs/";

async function calendar(env: Env) {
  const call = await google(env);
  return async <T>(path: string, method = "GET", body?: unknown): Promise<T | null> => {
    const res = await call(`${API}${path}`, { method, ...(body ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}) });
    if (res.ok) return res.status === 204 ? null : res.json<T>();
    if ((res.status === 404 || res.status === 410) && method !== "GET") { await res.body?.cancel(); return null; }
    const text = await res.text();
    if (/accessNotConfigured|SERVICE_DISABLED/.test(text)) throw new CalendarError("Turn on the Google Calendar API in your Google Cloud project, then wait a few minutes.", text.match(/https:\/\/console\.(?:developers|cloud)\.google\.com\/[^\s"\\]+/)?.[0]);
    if (res.status === 401 || /insufficient/i.test(text)) { await env.DB.prepare("UPDATE calendar_sync SET granted = 0").run(); throw new CalendarError("Google no longer lets the agent use your calendar. Connect Google again in Settings."); }
    throw new Error(`Google Calendar answered ${res.status}`);
  };
}

const startOf = (e: Entry) => (e.start?.dateTime ? Date.parse(e.start.dateTime) : null);
const endOf = (e: Entry) => (e.end?.dateTime ? Date.parse(e.end.dateTime) : null);
const mine = (e: Entry) => Boolean(e.extendedProperties?.private?.jobAgent);
const JOB_WORDS = /\b(interview|assessment|test|challenge|hackerrank|codesignal|codility|coding|recruiter|screen(ing)?|hiring|job|exam|oa)\b/i;

/** Does a calendar entry name the company, a person there, or carry the same link? Alex may have typed only a word or two. */
function names(e: Entry, k: Known): boolean {
  const text = [e.summary, e.description, e.location, e.hangoutLink, e.organizer?.email, e.organizer?.displayName, ...(e.attendees ?? []).filter((a) => !a.self).flatMap((a) => [a.email, a.displayName])].filter(Boolean).join("\n");
  if (k.link && text.includes(k.link)) return true;
  const words = ` ${norm(text)} `, first = norm(k.company ?? k.title.replace(/^\w+: /, "")).split(" ").find((w) => w.length > 2 && !["the", "inc", "llc"].includes(w));
  // An address such as "gammabuild.com" holds the first word of the company's name too
  if (first && (words.includes(` ${first} `) || (first.length > 4 && words.includes(first)))) return true;
  return (k.people ?? "").split("\n").some((p) => p && words.includes(` ${norm(p)} `));
}

/** The entry that already covers an event. sure: false when only the time fits, which is a question for Alex. */
export function findExisting(entries: Entry[], k: Known, all: Known[], tz: string): { entry: Entry; sure: boolean } | null {
  const theirs = entries.filter((e) => !mine(e) && e.status !== "cancelled" && e.id !== k.not_same && !all.some((o) => o.id !== k.id && o.calendar_id === e.id));
  const uid = theirs.find((e) => k.invite && e.iCalUID === k.invite && (!k.fixed || startOf(e) === null || Math.abs(startOf(e)! - k.starts_at!) < DAY));
  if (uid) return { entry: uid, sure: true };
  if (!k.fixed) {
    // An assessment Alex planned: names the company, before the deadline, and is not the interview there
    const hit = theirs.find((e) => {
      const at = startOf(e) ?? (e.start?.date ? Date.parse(`${e.start.date}T12:00Z`) : null);
      return at !== null && at >= Math.max(now() - DAY, (k.opens_at ?? 0) - DAY) && at <= k.due_at! + DAY / 2 && names(e, k) && !/\b(interview|call)\b/i.test(e.summary ?? "") && !all.some((o) => o.id !== k.id && o.fixed && o.starts_at === at);
    });
    return hit ? { entry: hit, sure: true } : null;
  }
  const near = theirs.filter((e) => startOf(e) !== null && Math.abs(startOf(e)! - k.starts_at!) <= 15 * MINUTE && !["workingLocation", "outOfOffice", "focusTime"].includes(e.eventType ?? ""));
  const named = near.find((e) => names(e, k) || JOB_WORDS.test(e.summary ?? ""));
  if (named) return { entry: named, sure: true };
  const allDay = theirs.find((e) => e.start?.date === dateIn(tz, k.starts_at!) && names(e, k));
  if (allDay) return { entry: allDay, sure: true };
  // Named, on the same day, but at another hour: one of the two is wrong
  const sameDay = theirs.find((e) => startOf(e) !== null && dateIn(tz, startOf(e)!) === dateIn(tz, k.starts_at!) && names(e, k) && !all.some((o) => o.id !== k.id && o.starts_at === startOf(e)));
  const maybe = near[0] ?? sameDay;
  return maybe ? { entry: maybe, sure: false } : null;
}

const set = (env: Env, id: number, changes: Partial<Record<"starts_at" | "ends_at" | "calendar_id" | "calendar_own" | "dirty" | "status", string | number | null>>) => {
  const keys = Object.keys(changes);
  return env.DB.prepare(`UPDATE events SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).bind(...Object.values(changes), now(), id).run();
};
const closeItem = (env: Env, dedupe: string) => env.DB.prepare("UPDATE action_items SET status = 'done', resolved_at = ? WHERE dedupe = ? AND status = 'open'").bind(now(), dedupe).run();

/** Finishes what is over. A planned assessment is asked about, because only Alex knows whether it is done. */
export async function tidy(env: Env) {
  const t = now();
  await env.DB.prepare("UPDATE events SET status = 'done', dirty = 0 WHERE status = 'open' AND ((fixed = 1 AND ends_at < ?1) OR (fixed = 0 AND due_at < ?1))").bind(t).run();
  await env.DB.prepare("UPDATE action_items SET status = 'done', resolved_at = ?1 WHERE status = 'open' AND kind IN ('event_done', 'calendar_check') AND json_extract(payload, '$.event') NOT IN (SELECT id FROM events WHERE status = 'open')").bind(t).run();
  const { results } = await env.DB.prepare("SELECT * FROM events WHERE status = 'open' AND fixed = 0 AND ends_at < ?").bind(t).all<EventRow>();
  for (const e of results) if (!await env.DB.prepare("SELECT 1 FROM action_items WHERE dedupe = ?").bind(`done:${e.id}:${e.starts_at}`).first()) {
    await addAction(env, { kind: "event_done", title: `Did you finish it? ${e.title}`, detail: "The planned time has passed and the deadline has not.", ...(e.application_id ? { applicationId: e.application_id } : {}), payload: { event: e.id }, dedupe: `done:${e.id}:${e.starts_at}` });
  }
}

export async function syncCalendar(env: Env): Promise<string | null> {
  await tidy(env);
  await mergeSame(env);
  if (!await env.DB.prepare("SELECT 1 FROM calendar_sync WHERE granted = 1").first()) {
    // Asked once. Settings and Schedule keep showing that it is not connected.
    if (!await env.DB.prepare("SELECT 1 FROM action_items WHERE dedupe = 'calendar-access'").first()) await addAction(env, { kind: "system", title: "Let the agent use your calendar", detail: "Connect Google again in Settings and tick the calendar box. Interviews and assessments then go on your Google Calendar.", dedupe: "calendar-access" });
    return null;
  }
  const { results: events } = await env.DB.prepare(`SELECT e.*, j.company, (SELECT group_concat(name, char(10)) FROM contacts c WHERE c.application_id = e.application_id) AS people FROM events e
    LEFT JOIN applications a ON a.id = e.application_id LEFT JOIN jobs j ON j.id = a.job_id WHERE e.status = 'open' OR (e.dirty = 1 AND e.calendar_id IS NOT NULL) ORDER BY COALESCE(e.starts_at, e.due_at)`).all<Known>();
  if (!events.length) return null;
  const s = await getSettings(env), t = now(), cal = await calendar(env);
  const last = Math.max(...events.map((e) => Math.max(e.ends_at ?? 0, e.due_at ?? 0)), t) + 2 * DAY;
  const entries: Entry[] = [];
  let page = "";
  do {
    const res = await cal<{ items?: Entry[]; nextPageToken?: string }>("?" + new URLSearchParams({ timeMin: new Date(t - 2 * DAY).toISOString(), timeMax: new Date(last).toISOString(), singleEvents: "true", showDeleted: "true", maxResults: "2500", ...(page ? { pageToken: page } : {}) }));
    entries.push(...(res?.items ?? [])); page = res?.nextPageToken ?? "";
  } while (page);
  const byId = new Map(entries.map((e) => [e.id, e]));

  let changed = 0;
  for (const k of events) {
    const placed = k.calendar_id && k.calendar_id !== "none";
    if (k.status !== "open") {
      // Done early or called off: only the agent's own entry goes, and only if it is still ahead
      if (placed && k.calendar_own && (k.starts_at ?? 0) > t) { await cal(`/${k.calendar_id}`, "DELETE"); changed++; }
      await set(env, k.id, { dirty: 0 });
      continue;
    }
    if (k.calendar_id === "none") { if (k.dirty) await set(env, k.id, { dirty: 0 }); continue; }
    if (placed) {
      const entry = byId.get(k.calendar_id!);
      if (!entry || entry.status === "cancelled") {
        // Alex removed it. The schedule here still shows it.
        await set(env, k.id, { calendar_id: "none", dirty: 0 }); await log(env, "left an event off your calendar, because you removed it", k.title);
        continue;
      }
      const start = startOf(entry), end = endOf(entry);
      // Alex moved it on the calendar. A time from the employer that just changed goes first.
      if (start && end && (start !== k.starts_at || end !== k.ends_at) && !(k.dirty && k.calendar_own)) { await set(env, k.id, { starts_at: start, ends_at: end }); k.starts_at = start; k.ends_at = end; }
      if (k.calendar_own) {
        // An invitation Alex accepted later, or an entry Alex typed in: one is enough
        const other = findExisting(entries, k, events, s.timezone);
        if (other?.sure) { await cal(`/${k.calendar_id}`, "DELETE"); await set(env, k.id, { calendar_id: other.entry.id, calendar_own: 0, dirty: 0, ...(startOf(other.entry) && endOf(other.entry) ? { starts_at: startOf(other.entry), ends_at: endOf(other.entry) } : {}) }); changed++; continue; }
      }
      if (!k.dirty) continue;
    } else {
      const other = findExisting(entries, k, events, s.timezone);
      if (other?.sure) {
        await set(env, k.id, { calendar_id: other.entry.id, calendar_own: 0, dirty: 0, ...(!k.fixed && startOf(other.entry) && endOf(other.entry) ? { starts_at: startOf(other.entry), ends_at: endOf(other.entry) } : {}) });
        k.calendar_id = other.entry.id;
        await closeItem(env, `same:${k.id}`); await log(env, "found an event already on your calendar", k.title);
        continue;
      }
      if (other) {
        const at = new Intl.DateTimeFormat("en-US", { timeZone: s.timezone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
        await addAction(env, { kind: "calendar_check", title: `Is this already on your calendar? ${k.title}`, detail: `The email says ${at.format(k.starts_at!)}. Your calendar has “${other.entry.summary ?? "an event without a title"}” on ${at.format(startOf(other.entry)!)}. Nothing was added.`, ...(k.application_id ? { applicationId: k.application_id } : {}), payload: { event: k.id, entry: other.entry.id }, dedupe: `same:${k.id}` });
        continue;
      }
    }
    if (!k.fixed && !k.starts_at) {
      const live = entries.filter((e) => e.status !== "cancelled" && e.transparency !== "transparent" && e.eventType !== "workingLocation" && !e.attendees?.some((a) => a.self && a.responseStatus === "declined"));
      const busyDays = new Set<string>();
      for (const e of live) if (e.start?.date) for (let d = Date.parse(e.start.date); d < Date.parse(e.end?.date ?? e.start.date) || d === Date.parse(e.start.date); d += DAY) busyDays.add(new Date(d).toISOString().slice(0, 10));
      const slot = pickSlot({ now: t, opens: k.opens_at, due: k.due_at!, minutes: k.minutes, tz: s.timezone, weekday: s.weekdayHours, weekend: s.weekendHours, busyDays,
        busy: [...live.flatMap((e) => (startOf(e) && endOf(e) ? [{ start: startOf(e)!, end: endOf(e)! }] : [])), ...events.flatMap((e) => (e.id !== k.id && e.status === "open" && e.starts_at && e.ends_at ? [{ start: e.starts_at, end: e.ends_at }] : []))] });
      if (!slot) { await addAction(env, { kind: "system", title: `No free time before the deadline: ${k.title}`, detail: `It takes about ${k.minutes} minutes. Make room on your calendar or change your hours in Settings.`, dedupe: `slot:${k.id}` }); continue; }
      await closeItem(env, `slot:${k.id}`);
      k.starts_at = slot.start; k.ends_at = slot.end;
      await set(env, k.id, { starts_at: slot.start, ends_at: slot.end });
    }
    const due = k.due_at ? new Intl.DateTimeFormat("en-US", { timeZone: s.timezone, month: "short", day: "numeric" }).format(k.due_at) : "";
    const body = {
      summary: due ? `${k.title} (due ${due})` : k.title,
      description: [k.evidence && `From the email: “${k.evidence}”`, k.link, k.fixed ? "" : "Your job tracker picked this time. Move it if another one suits you better.", `${HOME}#/${k.application_id ? `applications/${k.application_id}` : "schedule"}`].filter(Boolean).join("\n\n"),
      ...(k.link ? { location: k.link } : {}),
      start: { dateTime: new Date(k.starts_at!).toISOString() }, end: { dateTime: new Date(k.ends_at!).toISOString() },
      extendedProperties: { private: { jobAgent: String(k.id) } },
    };
    if (placed) await cal(`/${k.calendar_id}`, "PATCH", body);
    else {
      // The ID is chosen here, so a run that stops halfway can't add it twice
      const id = `jobagent${k.id}t${now()}`, old = entries.find((e) => e.extendedProperties?.private?.jobAgent === String(k.id) && e.status !== "cancelled");
      if (old) await cal(`/${old.id}`, "PATCH", body); else await cal("", "POST", { id, ...body });
      await set(env, k.id, { calendar_id: old?.id ?? id, calendar_own: 1 });
      await log(env, "added an event to your calendar", body.summary, k.application_id ? { applicationId: k.application_id } : {});
    }
    await set(env, k.id, { dirty: 0 });
    changed++;
  }
  await env.DB.prepare("UPDATE calendar_sync SET last_ok_at = ?, last_error = NULL").bind(t).run();
  await closeItem(env, "calendar-error");
  return changed ? `Changed ${changed} on your calendar` : null;
}
/** For an assessment: a new time, from now on */
export const replan = (env: Env, id: number) => env.DB.batch([
  env.DB.prepare("UPDATE events SET starts_at = NULL, ends_at = NULL, dirty = 1, calendar_id = CASE WHEN calendar_own = 1 AND calendar_id != 'none' THEN calendar_id END, calendar_own = 1 WHERE id = ? AND fixed = 0 AND status = 'open'").bind(id),
  env.DB.prepare("UPDATE tasks SET next_at = 0 WHERE name = 'calendar'"),
]);
