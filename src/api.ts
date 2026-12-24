/** The dashboard's API. Only the website reaches this, after the PIN (src/index.ts). */
import { z } from "zod";
import { spentThisMonth } from "./ai";
import { vaultDelete, vaultHas, vaultPut } from "./crypto";
import { addApplied, mergeApplied, recordApplied } from "./applied";
import { closeActions, getApp, getJob, getProfile, getSettings, log, moveApp, saveProfile, saveSettings, updateApp, type AppRow, type ResumeRow } from "./db";
import { addJob, addSource, describeApplied, UserError } from "./discovery";
import type { Env } from "./env";
import { connectUrl, disconnect, finishConnect } from "./gmail";
import { send } from "./notify";
import { completeProfile, Profile, Settings, WAITING } from "./schema";
import { think } from "./queue";
import { findBoard } from "./career";
import { parseBoardUrl, SOURCES } from "./sources";
import { retryThinking } from "./thinking";
import { interval, TASKS, type Task } from "./tick";
import { DAY, errorText, now } from "./util";
import { replan } from "./calendar";
import { bringBack } from "./cleanup";
import { UNANSWERED } from "./email";

interface Ctx { env: Env; request: Request; url: URL; actor: string; id: number; params: string[] }
type Handler = (c: Ctx) => Promise<unknown>;

const bad = (message: string): never => { throw new UserError(message); };
const body = async <S extends z.ZodType>(c: Ctx, schema: S): Promise<z.infer<S>> => {
  const parsed = schema.safeParse(await c.request.json().catch(() => null));
  return parsed.success ? parsed.data : bad(z.prettifyError(parsed.error));
};
const all = async (env: Env, sql: string, ...args: unknown[]) => (await env.DB.prepare(sql).bind(...args).all()).results;
const count = async (env: Env, sql: string, ...args: unknown[]) => (await env.DB.prepare(sql).bind(...args).first<{ n: number }>())!.n;
const APPLICATIONS = `SELECT a.id, a.status, a.created_at, a.updated_at, a.submitted_at, a.cleared_at, j.company, j.title, j.location,
  (SELECT MAX(received_at) FROM emails e WHERE e.application_id = a.id) AS last_email FROM applications a JOIN jobs j ON j.id = a.job_id`;

const EMAIL = "e.id, e.thread_id, e.direction, e.sender, e.recipient, e.subject, e.received_at, e.kind, e.summary, e.suggested_reply, e.application_id, j.company, j.title";
const EVENTS = `SELECT v.id, v.what, v.title, v.application_id, v.thread_id, v.fixed, v.starts_at, v.ends_at, v.due_at, v.minutes, v.link, v.evidence, v.status, v.calendar_id, v.calendar_own, j.title AS job_title
  FROM events v LEFT JOIN applications a ON a.id = v.application_id LEFT JOIN jobs j ON j.id = a.job_id`;
/** Jobs on the list that wait for Alex's yes or no. Leads have no description, so they have no score. */
const TO_DECIDE = "'recommended', 'needs_description'";
const hasCalendar = async (env: Env) => Boolean(await env.DB.prepare("SELECT 1 FROM calendar_sync WHERE granted = 1").first());
const soon = (env: Env, task: Task) => env.DB.prepare("UPDATE tasks SET next_at = 0 WHERE name = ?").bind(task).run();

const needApp = async (c: Ctx): Promise<AppRow> => (await getApp(c.env, c.id)) ?? bad("That application no longer exists");

async function queueResume(env: Env, r: { id: number; r2_key: string }) {
  await env.DB.prepare("UPDATE thinking SET status = 'failed', input = '' WHERE kind = 'profile' AND status IN ('waiting', 'claimed')").run();
  await think(env, "profile", r.id, { r2Key: r.r2_key });
}

const routes: [string, RegExp, Handler][] = [
  ["GET", /^\/overview$/, async ({ env }) => {
    const s = await getSettings(env), week = now() - 7 * DAY;
    const [byStatus, lastWeek, open, recommended, unanswered, events, recent, tasks, waiting, checkin, running, resume, profile, spent, calendar] = await Promise.all([
      all(env, "SELECT status, COUNT(*) AS n FROM applications GROUP BY status"),
      count(env, "SELECT COUNT(*) AS n FROM applications WHERE submitted_at >= ?", week),
      count(env, "SELECT COUNT(*) AS n FROM action_items WHERE status = 'open'"),
      count(env, `SELECT COUNT(*) AS n FROM jobs WHERE status IN (${TO_DECIDE})`),
      all(env, `SELECT ${EMAIL} ${UNANSWERED} ORDER BY e.received_at DESC LIMIT 20`),
      all(env, `${EVENTS} WHERE v.status = 'open' ORDER BY COALESCE(v.starts_at, v.due_at) LIMIT 5`),
      all(env, "SELECT at, actor, event, detail, level, application_id FROM activity WHERE event != 'the scheduled Claude task checked in' ORDER BY id DESC LIMIT 8"),
      all(env, "SELECT name, next_at FROM tasks") as Promise<{ name: string; next_at: number }[]>,
      count(env, "SELECT COUNT(*) AS n FROM thinking WHERE status IN ('waiting', 'claimed')"),
      env.DB.prepare("SELECT MAX(at) AS at FROM activity WHERE event = 'the scheduled Claude task checked in'").first<{ at: number | null }>(),
      all(env, "SELECT task, started_at FROM runs WHERE status = 'running'"),
      count(env, "SELECT COUNT(*) AS n FROM resumes WHERE deleted_at IS NULL"), getProfile(env), spentThisMonth(env), hasCalendar(env),
    ]);
    const n = Object.fromEntries(byStatus.map((r) => [r.status as string, r.n as number]));
    return {
      enabled: s.agentEnabled, thinking: s.thinking, running, unanswered, events, recent,
      counts: { week: lastWeek, total: byStatus.reduce((t, r) => t + (r.n as number), 0), waiting: WAITING.reduce((t, k) => t + (n[k] ?? 0), 0), interviews: n.interview ?? 0, offers: n.offer ?? 0, recommended, actions: open },
      next: Object.fromEntries(tasks.map((t) => [t.name, t.next_at])), thinkingWaiting: waiting, lastCheckIn: checkin?.at ?? null, spent,
      setup: { gmail: await vaultHas(env, "gmail"), calendar, claude: Boolean(checkin?.at) || (s.thinking === "api" && Boolean(env.ANTHROPIC_API_KEY)), resume: resume > 0, profile: Boolean(profile?.confirmed), titles: s.titles.length > 0 },
    };
  }],

  ["GET", /^\/applications$/, ({ env }) => all(env, `${APPLICATIONS} ORDER BY a.updated_at DESC LIMIT 2000`)],
  ["GET", /^\/applications\/(\d+)$/, async (c) => {
    const app = await needApp(c), job = (await getJob(c.env, app.job_id))!;
    return {
      app: { id: app.id, status: app.status, submitted_at: app.submitted_at, created_at: app.created_at, notes: app.notes, keep: Boolean(app.keep), cleared_at: app.cleared_at }, job: { ...job, assessment: job.assessment && JSON.parse(job.assessment) },
      history: await all(c.env, "SELECT from_status, to_status, note, at FROM application_events WHERE application_id = ? ORDER BY at, id", app.id),
      emails: await all(c.env, `SELECT e.id, e.thread_id, e.direction, e.sender, e.recipient, e.subject, e.received_at, e.kind, e.summary, e.body, e.suggested_reply, e.id IN (SELECT e.id ${UNANSWERED}) AS unanswered FROM emails e WHERE e.application_id = ? AND e.kind != 'unread' ORDER BY e.received_at DESC`, app.id),
      people: await all(c.env, "SELECT id, name, title, email, phone, linkedin, linkedin_sure FROM contacts WHERE application_id = ? ORDER BY id", app.id),
      events: await all(c.env, `${EVENTS} WHERE v.application_id = ? ORDER BY COALESCE(v.starts_at, v.due_at) DESC`, app.id),
      actions: await all(c.env, "SELECT id, kind, title, detail FROM action_items WHERE application_id = ? AND status = 'open'", app.id),
    };
  }],
  // What Alex adds to a job: notes, the job post, and whether it is ever cleared
  ["PUT", /^\/applications\/(\d+)$/, async (c) => {
    const app = await needApp(c), d = await body(c, z.object({ notes: z.string().max(20_000).optional(), keep: z.boolean().optional(), description: z.string().trim().min(1).max(60_000).optional() }));
    if (app.cleared_at && d.description) bad("This job's details were cleared. Set its status first to bring it back.");
    await updateApp(c.env, app.id, { notes: d.notes ?? app.notes, keep: Number(d.keep ?? app.keep) });
    if (d.description) await describeApplied(c.env, (await getJob(c.env, app.job_id))!, d.description);
  }],
  // Alex records what happened outside the agent
  ["POST", /^\/applications\/(\d+)\/status$/, async (c) => {
    const { status } = await body(c, z.object({ status: z.enum(["submitted", "assessment", "interview", "offer", "rejected", "withdrawn"]) }));
    const app = await needApp(c);
    if (app.status === status) return;
    await moveApp(c.env, app.id, app.status, status, "Set by you", status !== "withdrawn" && !app.submitted_at ? { submitted_at: now() } : {}, c.actor);
    if (app.cleared_at && status !== "rejected" && status !== "withdrawn") await bringBack(c.env, app.id);
    await closeActions(c.env, app.id);
    await closeActions(c.env, app.id, ["status_check"]);   // these come from an email, and are now settled
  }],
  ["POST", /^\/applications\/(\d+)\/join$/, async (c) => {
    const { into } = await body(c, z.object({ into: z.number().int() }));
    const problem = await mergeApplied(c.env, await needApp(c), (await getApp(c.env, into)) ?? bad("That application no longer exists"), c.actor);
    if (problem) bad(problem);
  }],
  ["GET", /^\/actions$/, ({ env }) => all(env, `SELECT i.*, j.company, j.title AS job_title FROM action_items i LEFT JOIN applications a ON a.id = i.application_id LEFT JOIN jobs j ON j.id = a.job_id
    WHERE i.status = 'open' ORDER BY CASE i.kind WHEN 'calendar_check' THEN 0 WHEN 'event_done' THEN 1 WHEN 'date_check' THEN 2 ELSE 3 END, i.id`).then((rows) => rows.map((r) => ({ ...r, payload: JSON.parse(r.payload as string) as unknown })))],
  ["POST", /^\/actions\/(\d+)\/done$/, async (c) => {
    await c.env.DB.prepare("UPDATE action_items SET status = 'done', resolved_at = ? WHERE id = ?").bind(now(), c.id).run();
  }],
  // Alex confirms an application that was found in an email
  ["POST", /^\/actions\/(\d+)\/add$/, async (c) => {
    const item = await c.env.DB.prepare("SELECT payload, detail, email_id FROM action_items WHERE id = ? AND kind = 'status_check' AND status = 'open'").bind(c.id).first<{ payload: string; detail: string | null; email_id: string }>();
    const { add, url } = JSON.parse(item?.payload ?? "{}") as { add?: { company: string; role: string; status: string; at: number }; url?: string };
    if (!add) return bad("There is nothing to add");
    const app = await addApplied(c.env, { ...add, url: url ?? "", note: item!.detail ?? "" }, c.actor);
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE emails SET application_id = ? WHERE id = ?").bind(app?.id ?? null, item!.email_id),
      c.env.DB.prepare("UPDATE action_items SET status = 'done', resolved_at = ? WHERE id = ?").bind(now(), c.id),
    ]);
  }],
  ["POST", /^\/actions\/(\d+)\/retry$/, async (c) => {
    const item = await c.env.DB.prepare("SELECT payload FROM action_items WHERE id = ? AND status = 'open'").bind(c.id).first<{ payload: string }>();
    const id = item && (JSON.parse(item.payload) as { retryThinking?: number }).retryThinking;
    if (!id) return bad("There is nothing to try again");
    await retryThinking(c.env, id);
    await c.env.DB.prepare("UPDATE action_items SET status = 'done', resolved_at = ? WHERE id = ?").bind(now(), c.id).run();
  }],

  ["GET", /^\/jobs$/, async ({ env }) => (await all(env, `SELECT id, company, title, location, remote, salary_min, salary_max, url, kind, status, reason, score, assessment, priority, found_at FROM jobs
    WHERE status IN ('recommended', 'saved', 'new', 'scoring', 'needs_description', 'low_match', 'filtered', 'dismissed', 'duplicate') ORDER BY priority DESC, score IS NULL, score DESC, found_at DESC LIMIT 1000`)).map((j) => ({ ...j, assessment: j.assessment && JSON.parse(j.assessment as string) }))],
  ["GET", /^\/jobs\/(\d+)\/description$/, async (c) => ({ description: (await getJob(c.env, c.id))?.description ?? "" })],
  ["POST", /^\/jobs$/, async (c) => {
    const j = await body(c, z.object({ url: z.url({ protocol: /^https?$/ }), company: z.string().trim().max(200).default(""), title: z.string().trim().max(300).default(""), location: z.string().trim().max(300).default(""), description: z.string().trim().max(60_000).default(""), alreadyApplied: z.boolean().default(false) }));
    const job = await addJob(c.env, j);
    await log(c.env, "added a job", `${job.title} at ${job.company}`, { actor: c.actor });
    if (j.alreadyApplied) await recordApplied(c.env, job, c.actor);
    return { id: job.id };
  }],
  ["POST", /^\/jobs\/(\d+)\/applied$/, async (c) => ({ id: await recordApplied(c.env, (await getJob(c.env, c.id)) ?? bad("That job is no longer on the list"), c.actor) })],
  // On Alex's own list of jobs to apply to
  ["POST", /^\/jobs\/(\d+)\/save$/, async (c) => {
    const { on } = await body(c, z.object({ on: z.boolean() }));
    await c.env.DB.prepare(on ? "UPDATE jobs SET status = 'saved', reason = NULL WHERE id = ? AND status != 'applying'" : "UPDATE jobs SET status = CASE WHEN score IS NULL THEN 'needs_description' ELSE 'recommended' END WHERE id = ? AND status = 'saved'").bind(c.id).run();
  }],
  ["POST", /^\/jobs\/(\d+)\/dismiss$/, async (c) => { await c.env.DB.prepare("UPDATE jobs SET status = 'dismissed', reason = 'Dismissed by you' WHERE id = ? AND status != 'applying'").bind(c.id).run(); }],
  ["POST", /^\/jobs\/(\d+)\/score$/, async (c) => {
    const { description } = await body(c, z.object({ description: z.string().trim().max(60_000).optional() }));
    await c.env.DB.prepare("UPDATE jobs SET status = 'new', reason = NULL, priority = 1, description = COALESCE(?, description) WHERE id = ? AND status IN ('needs_description', 'filtered', 'low_match', 'dismissed', 'saved')").bind(description || null, c.id).run();
    await c.env.DB.prepare("UPDATE tasks SET next_at = 0 WHERE name = 'discovery'").run();
  }],

  ["GET", /^\/emails$/, async ({ env }) => ({
    unanswered: await all(env, `SELECT ${EMAIL} ${UNANSWERED} ORDER BY e.received_at DESC LIMIT 100`),
    all: await all(env, `SELECT ${EMAIL} FROM emails e LEFT JOIN applications a ON a.id = e.application_id LEFT JOIN jobs j ON j.id = a.job_id WHERE e.kind NOT IN ('other', 'job_alert', 'unread') AND e.subject != '' ORDER BY e.received_at DESC LIMIT 500`),
  })],
  ["POST", /^\/emails\/([\w-]+)\/no-reply$/, async (c) => { await c.env.DB.prepare("UPDATE emails SET needs_reply = 0 WHERE id = ?").bind(c.params[0]!).run(); }],

  ["GET", /^\/events$/, async ({ env }) => ({ calendar: await hasCalendar(env), events: await all(env, `${EVENTS} WHERE v.status = 'open' OR COALESCE(v.starts_at, v.due_at) > ? ORDER BY COALESCE(v.starts_at, v.due_at)`, now() - 60 * DAY) })],
  ["POST", /^\/events\/(\d+)\/(done|cancelled)$/, async (c) => { await c.env.DB.prepare("UPDATE events SET status = ?, dirty = 1, updated_at = ? WHERE id = ? AND status = 'open'").bind(c.params[1]!, now(), c.id).run(); await soon(c.env, "calendar"); }],
  ["POST", /^\/events\/(\d+)\/replan$/, async (c) => { await replan(c.env, c.id); }],
  // Alex says whether a calendar entry is this event
  ["POST", /^\/events\/(\d+)\/same$/, async (c) => {
    const { entry, same } = await body(c, z.object({ entry: z.string().min(1).max(1100), same: z.boolean() }));
    await c.env.DB.prepare(same ? "UPDATE events SET calendar_id = ?, calendar_own = 0, dirty = 0 WHERE id = ?" : "UPDATE events SET not_same = ?, dirty = 1 WHERE id = ?").bind(entry, c.id).run();
    await soon(c.env, "calendar");
  }],

  // Only dates and outcomes, which stay after a job's details are cleared
  ["GET", /^\/stats$/, async ({ env }) => ({
    applications: await all(env, `SELECT a.id, a.status, COALESCE(a.submitted_at, a.created_at) AS at, (SELECT group_concat(DISTINCT to_status) FROM application_events e WHERE e.application_id = a.id) AS stages,
      (SELECT MIN(e.at) FROM application_events e WHERE e.application_id = a.id AND e.to_status IN ('assessment', 'interview', 'offer', 'rejected')) AS answered_at, j.company, j.title FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.submitted_at IS NOT NULL ORDER BY at`),
    emails: await all(env, "SELECT received_at AS at, direction FROM emails WHERE kind NOT IN ('other', 'job_alert', 'unread') AND received_at > ? ORDER BY at", now() - 84 * DAY),
  })],

  ["GET", /^\/activity$/, async ({ env, url }) => ({
    log: await all(env, "SELECT id, at, actor, event, detail, level, application_id FROM activity WHERE id < ? ORDER BY id DESC LIMIT 200", Number(url.searchParams.get("before")) || Number.MAX_SAFE_INTEGER),
    runs: await all(env, "SELECT * FROM runs ORDER BY id DESC LIMIT 50"),
    thinking: await all(env, "SELECT kind, status, COUNT(*) AS n, MIN(created_at) AS oldest FROM thinking WHERE status != 'done' AND NOT (status = 'failed' AND input = '') GROUP BY kind, status"),
  })],
  ["POST", /^\/run\/(\w+)$/, async (c) => {
    const task = c.params[0] as Task;
    if (!TASKS.includes(task)) bad("Unknown task");
    if (["discovery", "boards"].includes(task) && !(await getSettings(c.env)).agentEnabled) bad("The job search is off. Turn it on in Settings first.");
    await c.env.DB.prepare("UPDATE tasks SET next_at = 0 WHERE name = ?").bind(task).run();
    await log(c.env, `asked to run ${task} now`, "", { actor: c.actor });
  }],

  ["GET", /^\/settings$/, async ({ env }) => ({ settings: await getSettings(env), gmail: await vaultHas(env, "gmail"), calendar: await hasCalendar(env), mail: { imported: Boolean(await count(env, "SELECT COUNT(*) AS n FROM mail_sync WHERE imported = 1")), found: await count(env, "SELECT COUNT(*) AS n FROM emails"), unread: await count(env, "SELECT COUNT(*) AS n FROM emails WHERE kind = 'unread'") }, gmailReady: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET), webhook: await vaultHas(env, "webhook"), apiKey: Boolean(env.ANTHROPIC_API_KEY), spent: await spentThisMonth(env) })],
  ["PUT", /^\/settings$/, async (c) => {
    const s = await body(c, Settings), old = await getSettings(c.env);
    await saveSettings(c.env, s);
    for (const t of TASKS) await c.env.DB.prepare("UPDATE tasks SET next_at = MIN(next_at, ?) WHERE name = ?").bind(now() + interval(t, s), t).run();
    const changed = (Object.keys(s) as (keyof Settings)[]).filter((k) => JSON.stringify(s[k]) !== JSON.stringify(old[k]));
    // New targets: jobs that were ruled out may fit now
    if (["titles", "locations", "remote", "salaryMin", "excludeCompanies", "excludeKeywords"].some((k) => changed.includes(k as keyof Settings))) await refilter(c.env, s);
    if (changed.length) await log(c.env, "changed settings", changed.map((k) => `${k}: ${JSON.stringify(s[k]).slice(0, 120)}`).join("; "), { actor: c.actor });
  }],
  ["PUT", /^\/webhook$/, async (c) => {
    const { address } = await body(c, z.object({ address: z.url({ protocol: /^https$/ }) }));
    await send(address, "Job agent: notifications are connected.").catch((e) => bad(errorText(e)));
    await vaultPut(c.env, "webhook", address);
    await log(c.env, "set the notification address", "", { actor: c.actor });
  }],
  ["DELETE", /^\/webhook$/, async (c) => { await vaultDelete(c.env, "webhook"); await log(c.env, "removed the notification address", "", { actor: c.actor }); }],

  ["GET", /^\/sources$/, ({ env }) => all(env, "SELECT s.*, (SELECT COUNT(*) FROM jobs j WHERE j.source_id = s.id) AS jobs FROM sources s ORDER BY company")],
  ["POST", /^\/sources$/, async (c) => {
    const { url, company } = await body(c, z.object({ url: z.string(), company: z.string().trim().max(200).default("") }));
    const board = await findBoard(url).catch((e) => bad(`The page could not be read: ${errorText(e)}. Open a job there, press Apply, and paste the address that opens.`))
      ?? bad("The agent could not tell which job system that page uses. It reads Greenhouse, Lever, Ashby, SmartRecruiters, Recruitee and Workday. Open a job there, press Apply, and paste the address that opens.");
    await SOURCES[board.kind].list(board.token, { ...(await getSettings(c.env)), titles: ["engineer"] }).catch((e) => bad(`The career site could not be read: ${errorText(e)}`));
    if (!await addSource(c.env, board, company || (parseBoardUrl(url) ? "" : new URL(url).hostname.split(".").slice(-2, -1)[0]!), "user")) bad("That career site is already on the list");
    await c.env.DB.prepare("UPDATE tasks SET next_at = 0 WHERE name = 'discovery'").run();
    await log(c.env, "added a career site", url, { actor: c.actor });
  }],
  ["PUT", /^\/sources\/(\d+)$/, async (c) => { const { enabled } = await body(c, z.object({ enabled: z.boolean() })); await c.env.DB.prepare("UPDATE sources SET enabled = ? WHERE id = ?").bind(Number(enabled), c.id).run(); }],

  ["GET", /^\/profile$/, async ({ env }) => ({ profile: await getProfile(env), resumes: await all(env, "SELECT id, label, file_name, size, is_default, created_at FROM resumes WHERE deleted_at IS NULL ORDER BY id DESC"), reading: Boolean(await count(env, "SELECT COUNT(*) AS n FROM thinking WHERE kind = 'profile' AND status IN ('waiting', 'claimed')")) })],
  ["PUT", /^\/profile$/, async (c) => {
    // A dashboard tab opened before an update may not know every detail, and must not erase it
    const old = (await getProfile(c.env))?.value;
    await saveProfile(c.env, await body(c, z.preprocess((raw) => completeProfile(raw, old), Profile)), true);
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE action_items SET status = 'done', resolved_at = ? WHERE kind = 'profile' AND status = 'open'").bind(now()),
      c.env.DB.prepare("UPDATE tasks SET next_at = 0 WHERE name = 'discovery'"),
    ]);
    await log(c.env, "confirmed the profile", "", { actor: c.actor });
  }],
  ["POST", /^\/resumes$/, async (c) => {
    const form = await c.request.formData(), file = form.get("file"), label = String(form.get("label") ?? "").trim().slice(0, 100);
    if (!(file instanceof File)) return bad("Choose a file");
    if (file.size > 5_000_000) bad("The file is over 5 MB");
    const bytes = await file.arrayBuffer();
    if (new TextDecoder("latin1").decode(bytes.slice(0, 5)) !== "%PDF-") bad("The resume must be a PDF");
    const key = `resumes/${crypto.randomUUID()}.pdf`;
    await c.env.FILES.put(key, bytes, { httpMetadata: { contentType: "application/pdf" } });
    const fileName = file.name.replace(/[^\w .()-]/g, "_").slice(-120);
    const [, row] = await c.env.DB.batch<{ id: number }>([
      c.env.DB.prepare("UPDATE resumes SET is_default = 0"),
      c.env.DB.prepare("INSERT INTO resumes (label, file_name, r2_key, size, is_default, created_at) VALUES (?, ?, ?, ?, 1, ?) RETURNING id").bind(label || fileName.replace(/\.pdf$/i, ""), fileName, key, file.size, now()),
    ]);
    await queueResume(c.env, { id: row!.results[0]!.id, r2_key: key });
    await log(c.env, "uploaded a resume", label || fileName, { actor: c.actor });
  }],
  ["GET", /^\/resumes\/(\d+)$/, async (c) => {
    const r = await c.env.DB.prepare("SELECT * FROM resumes WHERE id = ? AND deleted_at IS NULL").bind(c.id).first<ResumeRow>(), file = r && await c.env.FILES.get(r.r2_key);
    return file ? new Response(file.body, { headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${r.file_name}"` } }) : new Response("Not found", { status: 404 });
  }],
  ["POST", /^\/resumes\/(\d+)\/default$/, async (c) => { await c.env.DB.prepare("UPDATE resumes SET is_default = (id = ?)").bind(c.id).run(); }],
  ["POST", /^\/resumes\/(\d+)\/read$/, async (c) => { const r = await c.env.DB.prepare("SELECT * FROM resumes WHERE id = ? AND deleted_at IS NULL").bind(c.id).first<ResumeRow>(); if (r) await queueResume(c.env, r); }],
  ["DELETE", /^\/resumes\/(\d+)$/, async (c) => {
    const r = await c.env.DB.prepare("UPDATE resumes SET deleted_at = ?, is_default = 0 WHERE id = ? RETURNING r2_key, label").bind(now(), c.id).first<{ r2_key: string; label: string }>();
    if (r) { await c.env.FILES.delete(r.r2_key); await log(c.env, "deleted a resume", r.label, { actor: c.actor }); }
  }],
  ["POST", /^\/gmail\/connect$/, async (c) => ({ url: await connectUrl(c.env, c.url.origin) })],
  ["GET", /^\/gmail\/callback$/, async (c) => {
    const code = c.url.searchParams.get("code"), state = c.url.searchParams.get("state");
    let result = "connected";
    try {
      if (!code || !state) throw new Error("Google did not grant access");
      await finishConnect(c.env, c.url.origin, code, state);
      await c.env.DB.batch([c.env.DB.prepare("UPDATE action_items SET status = 'done', resolved_at = ? WHERE dedupe IN ('gmail', 'calendar-access', 'calendar-error') AND status = 'open'").bind(now()), c.env.DB.prepare("UPDATE tasks SET next_at = 0 WHERE name = 'email'")]);
      await log(c.env, "connected Google", (await hasCalendar(c.env)) ? "Gmail, read only, and the calendar" : "Gmail, read only", { actor: c.actor });
    } catch (e) { result = errorText(e); }
    return new Response(null, { status: 303, headers: { Location: `/private/jobs/#/settings?gmail=${encodeURIComponent(result)}` } });
  }],
  ["DELETE", /^\/gmail$/, async (c) => { await disconnect(c.env); await log(c.env, "disconnected Gmail", "", { actor: c.actor }); }],
];

async function refilter(env: Env, s: Settings) {
  const { ruledOut, titleMatches } = await import("./matching");
  const { results } = await env.DB.prepare("SELECT id, company, title, location, remote, salary_max, status, description FROM jobs WHERE status IN ('new', 'filtered') AND priority = 0").all<{ id: number; company: string; title: string; location: string; remote: number | null; salary_max: number | null; status: string; description: string | null }>();
  const updates = results.flatMap((j) => {
    const reason = titleMatches(j.title, s) ? ruledOut(j, s) : "Title does not match your targets";
    const status = reason ? "filtered" : "new";
    return status === j.status ? [] : [env.DB.prepare("UPDATE jobs SET status = ?, reason = ? WHERE id = ?").bind(status, reason, j.id)];
  });
  for (let i = 0; i < updates.length; i += 50) await env.DB.batch(updates.slice(i, i + 50));
}

export async function handleApi(request: Request, env: Env, actor: string): Promise<Response> {
  const url = new URL(request.url), path = url.pathname.slice("/private/jobs/api".length);
  for (const [method, pattern, handler] of routes) {
    const m = path.match(pattern);
    if (!m || method !== request.method) continue;
    try {
      const out = await handler({ env, request, url, actor, id: Number(m[1]), params: m.slice(1) });
      return out instanceof Response ? out : Response.json(out ?? { ok: true });
    } catch (e) {
      if (e instanceof UserError) return Response.json({ error: e.message }, { status: 400 });
      console.error(method, path, errorText(e));
      return Response.json({ error: "Something went wrong. The Worker's logs have the details." }, { status: 500 });
    }
  }
  return Response.json({ error: "Not found" }, { status: 404 });
}
