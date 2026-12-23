/** The dashboard's API. Only the website reaches this, after the PIN (src/index.ts). */
import { z } from "zod";
import { spentThisMonth } from "./ai";
import { fit } from "./answers";
import { vaultDelete, vaultHas, vaultPut } from "./crypto";
import { addApplied, mergeApplied } from "./applied";
import { closeActions, getApp, getJob, getProfile, getSettings, log, moveApp, parseAnswers, parseFields, saveProfile, saveSettings, updateApp, type AppRow, type ResumeRow } from "./db";
import { addJob, addSource, UserError } from "./discovery";
import type { Env } from "./env";
import { connectUrl, disconnect, finishConnect } from "./gmail";
import { send } from "./notify";
import { completeProfile, Profile, Settings, WAITING } from "./schema";
import { think } from "./queue";
import { findBoard } from "./career";
import { parseBoardUrl, SOURCES } from "./sources";
import { accountById, readPassword, setPassword, windows } from "./accounts";
import { retryThinking } from "./thinking";
import { interval, TASKS, type Task } from "./tick";
import { errorText, now, startOfDay } from "./util";
import { queueApplication, remember } from "./workflow";

interface Ctx { env: Env; request: Request; url: URL; actor: string; id: number; params: string[] }
type Handler = (c: Ctx) => Promise<unknown>;

const bad = (message: string): never => { throw new UserError(message); };
const body = async <S extends z.ZodType>(c: Ctx, schema: S): Promise<z.infer<S>> => {
  const parsed = schema.safeParse(await c.request.json().catch(() => null));
  return parsed.success ? parsed.data : bad(z.prettifyError(parsed.error));
};
const all = async (env: Env, sql: string, ...args: unknown[]) => (await env.DB.prepare(sql).bind(...args).all()).results;
const count = async (env: Env, sql: string, ...args: unknown[]) => (await env.DB.prepare(sql).bind(...args).first<{ n: number }>())!.n;
const Value = z.union([z.string().trim().min(1).max(10_000), z.array(z.string()).min(1)]);
const APPLICATIONS = `SELECT a.id, a.status, a.created_at, a.updated_at, a.submitted_at, a.error, a.last_step, a.by_hand, j.id AS job_id, j.company, j.title, j.location, j.score, j.url, j.kind, r.label AS resume
  FROM applications a JOIN jobs j ON j.id = a.job_id LEFT JOIN resumes r ON r.id = a.resume_id`;

const needApp = async (c: Ctx): Promise<AppRow> => (await getApp(c.env, c.id)) ?? bad("That application no longer exists");

/** Back to the start of preparation, once no question is left open */
async function continueIfAnswered(c: Ctx, id: number) {
  if (await c.env.DB.prepare("SELECT 1 FROM action_items WHERE application_id = ? AND kind = 'question' AND status = 'open'").bind(id).first()) return;
  await moveApp(c.env, id, "needs_input", "queued", "All questions answered", { attempts: 0, next_attempt_at: 0 }, c.actor);
}

async function queueResume(env: Env, r: { id: number; r2_key: string }) {
  await env.DB.prepare("UPDATE thinking SET status = 'failed', input = '' WHERE kind = 'profile' AND status IN ('waiting', 'claimed')").run();
  await think(env, "profile", r.id, { r2Key: r.r2_key });
}

const needAccount = async (c: Ctx) => await accountById(c.env, c.id) ?? bad("That account does not exist");

const routes: [string, RegExp, Handler][] = [
  ["GET", /^\/overview$/, async ({ env }) => {
    const s = await getSettings(env), day = startOfDay(s.timezone);
    const [byStatus, today, open, recent, tasks, waiting, checkin, running, resume, profile, sources, spent] = await Promise.all([
      all(env, "SELECT status, COUNT(*) AS n FROM applications GROUP BY status"),
      count(env, "SELECT COUNT(*) AS n FROM applications WHERE submitted_at >= ?", day),
      count(env, "SELECT COUNT(*) AS n FROM action_items WHERE status = 'open'"),
      all(env, "SELECT at, actor, event, detail, level, application_id FROM activity ORDER BY id DESC LIMIT 12"),
      all(env, "SELECT name, next_at FROM tasks") as Promise<{ name: string; next_at: number }[]>,
      count(env, "SELECT COUNT(*) AS n FROM thinking WHERE status IN ('waiting', 'claimed')"),
      env.DB.prepare("SELECT MAX(at) AS at FROM activity WHERE event = 'the scheduled Claude task checked in'").first<{ at: number | null }>(),
      all(env, "SELECT task, started_at FROM runs WHERE status = 'running'"),
      count(env, "SELECT COUNT(*) AS n FROM resumes WHERE deleted_at IS NULL"), getProfile(env),
      count(env, "SELECT COUNT(*) AS n FROM sources WHERE enabled = 1"), spentThisMonth(env),
    ]);
    const n = Object.fromEntries(byStatus.map((r) => [r.status as string, r.n as number]));
    return {
      enabled: s.agentEnabled, submitMode: s.submitMode, thinking: s.thinking, running,
      counts: { today, total: byStatus.reduce((t, r) => t + (r.n as number), 0), sent: await count(env, "SELECT COUNT(*) AS n FROM applications WHERE submitted_at IS NOT NULL"), waiting: WAITING.reduce((t, k) => t + (n[k] ?? 0), 0), interviews: n.interview ?? 0, rejections: n.rejected ?? 0, offers: n.offer ?? 0, actions: open },
      recent, next: Object.fromEntries(tasks.map((t) => [t.name, t.next_at])), thinkingWaiting: waiting, lastCheckIn: checkin?.at ?? null, spent,
      setup: { resume: resume > 0, profile: Boolean(profile?.confirmed), titles: s.titles.length > 0, sources: sources > 0, gmail: await vaultHas(env, "gmail"), claude: Boolean(checkin?.at) || (s.thinking === "api" && Boolean(env.ANTHROPIC_API_KEY)) },
    };
  }],

  ["GET", /^\/applications$/, ({ env }) => all(env, `${APPLICATIONS} ORDER BY a.updated_at DESC LIMIT 2000`)],
  ["GET", /^\/applications\/(\d+)$/, async (c) => {
    const app = await needApp(c), job = (await getJob(c.env, app.job_id))!;
    return {
      app: { ...app, fields: parseFields(app), answers: parseAnswers(app) }, job: { ...job, assessment: job.assessment && JSON.parse(job.assessment) },
      sends: (await getSettings(c.env)).submitMode === "live",
      events: await all(c.env, "SELECT from_status, to_status, note, at FROM application_events WHERE application_id = ? ORDER BY id", app.id),
      emails: await all(c.env, "SELECT id, thread_id, sender, subject, received_at, kind, summary FROM emails WHERE application_id = ? ORDER BY received_at DESC", app.id),
      actions: await all(c.env, "SELECT id, kind, title, detail FROM action_items WHERE application_id = ? AND status = 'open'", app.id),
    };
  }],
  // The one place an application is authorized. Edited answers count as Alex's own.
  ["POST", /^\/applications\/(\d+)\/approve$/, async (c) => {
    const { answers: edits, remember: keep } = await body(c, z.object({ answers: z.record(z.string(), Value).default({}), remember: z.boolean().default(true) }));
    const app = await needApp(c), fields = parseFields(app), answers = parseAnswers(app);
    if (app.status !== "awaiting_approval") bad("This application is not waiting for approval");
    for (const [key, value] of Object.entries(edits)) {
      const field = fields.find((f) => f.key === key);
      const fitted = field && fit(field, value);
      if (!fitted) bad(`“${field?.label ?? key}” does not accept that answer`);
      else answers[key] = { value: fitted, source: "user", kind: answers[key]?.kind ?? "fact" };
    }
    if (keep) for (const f of fields) {
      const a = answers[f.key];
      // Prose is written for one job, so it is never reused
      if (a && a.kind === "fact" && (a.source === "ai" || a.source === "user")) await remember(c.env, f.label, a.value);
    }
    await moveApp(c.env, app.id, "awaiting_approval", "approved", "", { answers: JSON.stringify(answers), approved_at: now(), attempts: 0, next_attempt_at: 0 }, c.actor);
    await closeActions(c.env, app.id);
  }],
  // After a test run: Alex says to send this one
  ["POST", /^\/applications\/(\d+)\/send$/, async (c) => {
    if (!await moveApp(c.env, c.id, "filled", "approved", "Send it", { live: 1, approved_at: now(), attempts: 0, next_attempt_at: 0 }, c.actor)) bad("This application is not ready to send");
    await closeActions(c.env, c.id);
  }],
  ["POST", /^\/applications\/(\d+)\/retry$/, async (c) => {
    const app = await needApp(c);
    if (app.submit_intent_at) bad("Submit was already pressed for this application, so it can't be tried again");
    if (!await moveApp(c.env, app.id, ["failed", "manual"], "queued", "Try again", { attempts: 0, next_attempt_at: 0, error: null, approved_at: null, fields: "[]" }, c.actor)) bad("This application can't be tried again");
    await closeActions(c.env, app.id);
  }],
  // Alex records what happened outside the agent
  ["POST", /^\/applications\/(\d+)\/status$/, async (c) => {
    const { status } = await body(c, z.object({ status: z.enum(["submitted", "assessment", "interview", "offer", "rejected", "withdrawn", "manual"]) }));
    const app = await needApp(c);
    if (app.status === "submitting") bad("The agent is filling in this form right now. Wait a minute.");
    if (app.status === status) return;
    const sent = status !== "withdrawn" && status !== "manual";
    await moveApp(c.env, app.id, app.status, status, "Set by you", { ...(sent && !app.submitted_at ? { submitted_at: now() } : {}), ...(sent && app.status === "manual" ? { by_hand: 1 } : {}) }, c.actor);
    await closeActions(c.env, app.id);
    await closeActions(c.env, app.id, ["status_check"]);   // these come from an email, and are now settled
  }],
  ["POST", /^\/applications\/(\d+)\/join$/, async (c) => {
    const { into } = await body(c, z.object({ into: z.number().int() }));
    const problem = await mergeApplied(c.env, await needApp(c), (await getApp(c.env, into)) ?? bad("That application no longer exists"), c.actor);
    if (problem) bad(problem);
  }],
  ["GET", /^\/applications\/(\d+)\/screenshot$/, async (c) => {
    const app = await needApp(c), file = app.screenshot_key && await c.env.FILES.get(app.screenshot_key);
    return file ? new Response(file.body, { headers: { "Content-Type": "image/jpeg" } }) : new Response("Not found", { status: 404 });
  }],

  ["GET", /^\/actions$/, ({ env }) => all(env, `SELECT i.*, j.company, j.title AS job_title FROM action_items i LEFT JOIN applications a ON a.id = i.application_id LEFT JOIN jobs j ON j.id = a.job_id
    WHERE i.status = 'open' ORDER BY CASE i.kind WHEN 'offer' THEN 0 WHEN 'interview' THEN 1 WHEN 'assessment' THEN 2 WHEN 'recruiter' THEN 3 WHEN 'verify' THEN 4 ELSE 5 END, i.id`).then((rows) => rows.map((r) => ({ ...r, payload: JSON.parse(r.payload as string) as unknown })))],
  ["POST", /^\/actions\/(\d+)\/answer$/, async (c) => {
    const { value, scope } = await body(c, z.object({ value: Value, scope: z.enum(["always", "company", "once"]) }));
    const item = await c.env.DB.prepare("SELECT * FROM action_items WHERE id = ? AND kind = 'question' AND status = 'open'").bind(c.id).first<{ application_id: number; payload: string }>();
    if (!item) return bad("That question is already answered");
    const app = (await getApp(c.env, item.application_id))!, { key } = JSON.parse(item.payload) as { key: string };
    const field = parseFields(app).find((f) => f.key === key)!, fitted = fit(field, value) ?? bad("Pick one of the options");
    await updateApp(c.env, app.id, { answers: JSON.stringify({ ...parseAnswers(app), [key]: { value: fitted, source: "user", kind: "fact" } }) });
    if (scope !== "once") await remember(c.env, field.label, fitted, scope === "company" ? (await getJob(c.env, app.job_id))!.company : "");
    await c.env.DB.prepare("UPDATE action_items SET status = 'done', resolved_at = ? WHERE id = ?").bind(now(), c.id).run();
    await log(c.env, "answered a question", field.label, { actor: c.actor, applicationId: app.id });
    await continueIfAnswered(c, app.id);
  }],
  ["POST", /^\/actions\/(\d+)\/done$/, async (c) => {
    const item = await c.env.DB.prepare("SELECT kind, application_id FROM action_items WHERE id = ? AND status = 'open'").bind(c.id).first<{ kind: string; application_id: number | null }>();
    if (item && (item.kind === "sign_in" || (["question", "approval"].includes(item.kind) && item.application_id))) bad(item.kind === "sign_in" ? "Sign in, or withdraw the applications that wait for it" : "Answer it, or withdraw the application instead");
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
    WHERE status IN ('recommended', 'new', 'scoring', 'needs_description', 'low_match', 'filtered', 'dismissed', 'duplicate') ORDER BY priority DESC, score DESC, found_at DESC LIMIT 1000`)).map((j) => ({ ...j, assessment: j.assessment && JSON.parse(j.assessment as string) }))],
  ["GET", /^\/jobs\/(\d+)\/description$/, async (c) => ({ description: (await getJob(c.env, c.id))?.description ?? "" })],
  ["POST", /^\/jobs$/, async (c) => {
    const j = await body(c, z.object({ url: z.url({ protocol: /^https?$/ }), company: z.string().trim().max(200).default(""), title: z.string().trim().max(300).default(""), location: z.string().trim().max(300).default(""), description: z.string().trim().max(60_000).default(""), alreadyApplied: z.boolean().default(false) }));
    const job = await addJob(c.env, j);
    await log(c.env, "added a job", `${job.title} at ${job.company}`, { actor: c.actor });
    if (j.alreadyApplied) {
      const res = await queueApplication(c.env, job.id, c.actor, true);
      if ("reason" in res) return bad(res.reason);
      await moveApp(c.env, res.id, "queued", "submitted", "Applied before", { submitted_at: now(), by_hand: 1 }, c.actor);
    }
    return { id: job.id };
  }],
  ["POST", /^\/jobs\/(\d+)\/approve$/, async (c) => {
    const { allowRepeat } = await body(c, z.object({ allowRepeat: z.boolean().default(false) }));
    const res = await queueApplication(c.env, c.id, c.actor, allowRepeat);
    return "reason" in res ? bad(res.reason) : res;
  }],
  ["POST", /^\/jobs\/(\d+)\/dismiss$/, async (c) => { await c.env.DB.prepare("UPDATE jobs SET status = 'dismissed', reason = 'Dismissed by you' WHERE id = ? AND status != 'applying'").bind(c.id).run(); }],
  ["POST", /^\/jobs\/(\d+)\/priority$/, async (c) => { const { on } = await body(c, z.object({ on: z.boolean() })); await c.env.DB.prepare("UPDATE jobs SET priority = ? WHERE id = ?").bind(Number(on), c.id).run(); }],
  ["POST", /^\/jobs\/(\d+)\/score$/, async (c) => {
    const { description } = await body(c, z.object({ description: z.string().trim().max(60_000).optional() }));
    await c.env.DB.prepare("UPDATE jobs SET status = 'new', reason = NULL, priority = 1, description = COALESCE(?, description) WHERE id = ? AND status IN ('needs_description', 'filtered', 'low_match', 'dismissed')").bind(description || null, c.id).run();
    await c.env.DB.prepare("UPDATE tasks SET next_at = 0 WHERE name = 'discovery'").run();
  }],

  ["GET", /^\/rejections$/, async ({ env }) => {
    const sent = "FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.submitted_at IS NOT NULL";
    const reached = "(SELECT MAX(CASE to_status WHEN 'interview' THEN 2 WHEN 'assessment' THEN 1 ELSE 0 END) FROM application_events e WHERE e.application_id = a.id)";
    return {
      rows: await all(env, `SELECT a.id, j.company, j.title, j.score, a.submitted_at, (SELECT MAX(at) FROM application_events e WHERE e.application_id = a.id AND e.to_status = 'rejected') AS rejected_at, ${reached} AS reached ${sent} AND a.status = 'rejected' ORDER BY rejected_at DESC`),
      sent: await count(env, `SELECT COUNT(*) AS n ${sent}`),
      byScore: await all(env, `SELECT CASE WHEN j.score >= 90 THEN '90 to 100' WHEN j.score >= 80 THEN '80 to 89' WHEN j.score >= 70 THEN '70 to 79' WHEN j.score IS NULL THEN 'Not scored' ELSE 'Below 70' END AS band, COUNT(*) AS sent, SUM(a.status = 'rejected') AS rejected, SUM(a.status IN ('interview', 'offer') OR ${reached} = 2) AS interviews ${sent} GROUP BY band ORDER BY MAX(COALESCE(j.score, -1)) DESC`),
    };
  }],

  ["GET", /^\/activity$/, async ({ env, url }) => ({
    log: await all(env, "SELECT id, at, actor, event, detail, level, application_id FROM activity WHERE id < ? ORDER BY id DESC LIMIT 200", Number(url.searchParams.get("before")) || Number.MAX_SAFE_INTEGER),
    runs: await all(env, "SELECT * FROM runs ORDER BY id DESC LIMIT 50"),
    thinking: await all(env, "SELECT kind, status, COUNT(*) AS n, MIN(created_at) AS oldest FROM thinking WHERE status != 'done' AND NOT (status = 'failed' AND input = '') GROUP BY kind, status"),
  })],
  ["POST", /^\/run\/(\w+)$/, async (c) => {
    const task = c.params[0] as Task;
    if (!TASKS.includes(task)) bad("Unknown task");
    if (task !== "email" && !(await getSettings(c.env)).agentEnabled) bad("The agent is paused. Turn it on first.");
    await c.env.DB.prepare("UPDATE tasks SET next_at = 0 WHERE name = ?").bind(task).run();
    await log(c.env, `asked to run ${task} now`, "", { actor: c.actor });
  }],

  ["GET", /^\/settings$/, async ({ env }) => ({ settings: await getSettings(env), gmail: await vaultHas(env, "gmail"), mail: { imported: Boolean(await count(env, "SELECT COUNT(*) AS n FROM mail_sync WHERE imported = 1")), found: await count(env, "SELECT COUNT(*) AS n FROM emails"), unread: await count(env, "SELECT COUNT(*) AS n FROM emails WHERE kind = 'unread'") }, gmailReady: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET), webhook: await vaultHas(env, "webhook"), apiKey: Boolean(env.ANTHROPIC_API_KEY), spent: await spentThisMonth(env) })],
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

  // Sign-in windows for employer sites. The password is shown only when asked for, and each look is logged.
  ["GET", /^\/accounts$/, ({ env }) => all(env, "SELECT a.id, a.host, a.company, a.email, a.signed_in_at, a.session_until FROM employer_accounts a ORDER BY a.company")],
  ["POST", /^\/accounts\/(\d+)\/window$/, async (c) => {
    const a = await needAccount(c);
    return { url: await windows.open(c.env, a).catch((e) => { console.error("sign-in window", errorText(e)); return bad("The window could not be opened. Wait a minute and try again."); }) };
  }],
  ["POST", /^\/accounts\/(\d+)\/check$/, async (c) => windows.check(c.env, await needAccount(c))],
  ["POST", /^\/accounts\/(\d+)\/password$/, async (c) => {
    const a = await needAccount(c);
    await log(c.env, "looked at a saved password", a.company, { actor: c.actor });
    return { password: await readPassword(c.env, a) };
  }],
  ["PUT", /^\/accounts\/(\d+)$/, async (c) => {
    const { email, password } = await body(c, z.object({ email: z.email().optional(), password: z.string().min(8).max(200).optional() }));
    const a = await needAccount(c);
    if (email) await c.env.DB.prepare("UPDATE employer_accounts SET email = ? WHERE id = ?").bind(email, a.id).run();
    if (password) await setPassword(c.env, a, password);
    await log(c.env, "changed a saved sign-in", a.company, { actor: c.actor });
  }],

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

  ["GET", /^\/profile$/, async ({ env }) => ({ profile: await getProfile(env), resumes: await all(env, "SELECT id, label, file_name, size, is_default, created_at FROM resumes WHERE deleted_at IS NULL ORDER BY id DESC"), answers: (await all(env, "SELECT id, question, company, value, updated_at FROM answers ORDER BY question")).map((a) => ({ ...a, value: JSON.parse(a.value as string) as unknown })), reading: Boolean(await count(env, "SELECT COUNT(*) AS n FROM thinking WHERE kind = 'profile' AND status IN ('waiting', 'claimed')")) })],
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
    if (await count(c.env, "SELECT COUNT(*) AS n FROM applications WHERE resume_id = ? AND status IN ('queued', 'preparing', 'thinking', 'sign_in', 'needs_input', 'awaiting_approval', 'approved', 'submitting', 'filled')", c.id)) bad("An application in progress uses this resume");
    const r = await c.env.DB.prepare("UPDATE resumes SET deleted_at = ?, is_default = 0 WHERE id = ? RETURNING r2_key, label").bind(now(), c.id).first<{ r2_key: string; label: string }>();
    if (r) { await c.env.FILES.delete(r.r2_key); await log(c.env, "deleted a resume", r.label, { actor: c.actor }); }
  }],
  ["PUT", /^\/answers\/(\d+)$/, async (c) => { const { value } = await body(c, z.object({ value: Value })); await c.env.DB.prepare("UPDATE answers SET value = ?, updated_at = ? WHERE id = ?").bind(JSON.stringify(value), now(), c.id).run(); }],
  ["DELETE", /^\/answers\/(\d+)$/, async (c) => { await c.env.DB.prepare("DELETE FROM answers WHERE id = ?").bind(c.id).run(); }],

  ["POST", /^\/gmail\/connect$/, async (c) => ({ url: await connectUrl(c.env, c.url.origin) })],
  ["GET", /^\/gmail\/callback$/, async (c) => {
    const code = c.url.searchParams.get("code"), state = c.url.searchParams.get("state");
    let result = "connected";
    try {
      if (!code || !state) throw new Error("Google did not grant access");
      await finishConnect(c.env, c.url.origin, code, state);
      await c.env.DB.batch([c.env.DB.prepare("UPDATE action_items SET status = 'done', resolved_at = ? WHERE dedupe = 'gmail' AND status = 'open'").bind(now()), c.env.DB.prepare("UPDATE tasks SET next_at = 0 WHERE name = 'email'")]);
      await log(c.env, "connected Gmail", "Read only", { actor: c.actor });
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
