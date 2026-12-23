/**
 * The life of an application. Every step is saved before the next begins, so
 * an interruption at any point resumes from the last saved step:
 *
 *   queued > preparing > thinking > needs_input > awaiting_approval > approved > submitting > submitted
 *
 * A Workday form shows its questions page by page, so it goes round
 * queued > preparing > thinking / needs_input until the last page is reached.
 * sign_in waits for Alex to sign in to the employer's site (src/accounts.ts).
 *
 * Side exits: filled (test mode, waiting for a yes to send), manual (Alex
 * applies), unverified (submit was pressed but nothing confirmed it), failed.
 *
 * Applying twice is prevented by: one application per job (UNIQUE), a check
 * for the same company and title, and submit_intent_at, which is saved before
 * submit is pressed and never allows a second press.
 */
import type { Locator, Page } from "@cloudflare/playwright";
import { isSensitive, resolve, type LibraryAnswer } from "./answers";
import { applyUrl, browser, FILLABLE, loadResume, saveScreenshot } from "./browser";
import { askToSignIn, hostOf, loadCookies, saveCookies } from "./accounts";
import { alreadyApplied, importing } from "./applied";
import { addAction, closeActions, defaultResume, getApp, getJob, getProfile, getSettings, log, moveApp, parseAnswers, parseFields, updateApp, type AppRow, type JobRow, type ResumeRow } from "./db";
import type { Env } from "./env";
import { fill, findBlocker, pressSubmit, submitButton, type PageField } from "./forms";
import { think } from "./queue";
import { type Answers, type Field, type Profile, type Settings } from "./schema";
import { wizard, workdaySubmit, type Walk } from "./workday";
import { errorText, getJson, htmlToText, MINUTE, norm, now, startOfDay } from "./util";

const MAX_ATTEMPTS = 3;
const NO_ASK = "Every answer was approved before", WAITING = "waiting for your past applications to be read from email";
const name = (job: JobRow) => `${job.title} at ${job.company}`;

/** Starts an application. allowRepeat is only for Alex saying the match is a different job. */
export async function queueApplication(env: Env, jobId: number, actor: string, allowRepeat = false): Promise<{ id: number } | { reason: string }> {
  const job = await getJob(env, jobId);
  if (!job) return { reason: "That job no longer exists" };
  const repeat = allowRepeat ? null : await alreadyApplied(env, job);
  if (repeat) {
    await env.DB.prepare("UPDATE jobs SET status = 'duplicate', reason = ? WHERE id = ?").bind(repeat, job.id).run();
    return { reason: repeat };
  }
  const resume = await defaultResume(env);
  const row = await env.DB.prepare("INSERT INTO applications (job_id, resume_id, created_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id").bind(job.id, resume?.id ?? null, now(), now()).first<{ id: number }>();
  if (!row) return { reason: "An application for this job already exists" };
  await env.DB.batch([
    env.DB.prepare("UPDATE jobs SET status = 'applying' WHERE id = ?").bind(job.id),
    env.DB.prepare("INSERT INTO application_events (application_id, to_status, at) VALUES (?, 'queued', ?)").bind(row.id, now()),
  ]);
  await log(env, "started an application", name(job), { applicationId: row.id, actor });
  return row;
}

/** Work interrupted partway (a crash, a deploy) goes back to its last safe step */
export async function recover(env: Env) {
  const { results } = await env.DB.prepare("SELECT * FROM applications WHERE status IN ('preparing', 'submitting') AND updated_at < ?").bind(now() - 16 * MINUTE).all<AppRow>();
  for (const app of results) {
    if (app.status === "submitting" && app.submit_intent_at) await unverified(env, app, "The agent was interrupted right after pressing submit");
    else await retryOrFail(env, app, app.status === "submitting" ? "approved" : "queued", "Interrupted partway");
  }
}

async function retryOrFail(env: Env, app: AppRow, backTo: "queued" | "approved", error: string) {
  const attempts = app.attempts + 1;
  if (attempts < MAX_ATTEMPTS) { await moveApp(env, app.id, app.status, backTo, `Will try again: ${error}`, { attempts, error, next_attempt_at: now() + attempts * 15 * MINUTE }); return; }
  await moveApp(env, app.id, app.status, "failed", error, { attempts, error });
  const job = await getJob(env, app.job_id);
  await addAction(env, { kind: "error", title: `Could not finish: ${name(job!)}`, detail: error, applicationId: app.id, dedupe: `error:${app.id}`, payload: { url: job!.url, backTo } });
}

async function unverified(env: Env, app: AppRow, why: string) {
  if (!await moveApp(env, app.id, app.status, "unverified", why)) return;
  const job = await getJob(env, app.job_id);
  await addAction(env, { kind: "verify", title: `Was this sent? ${name(job!)}`, detail: `${why}. It will not be sent again. Look for a confirmation email or check the site.`, applicationId: app.id, dedupe: `verify:${app.id}`, payload: { url: job!.url } });
}

async function manual(env: Env, app: AppRow, job: JobRow, why: string) {
  if (!await moveApp(env, app.id, app.status, "manual", why)) return;
  await closeActions(env, app.id);
  await addAction(env, { kind: "manual", title: `Apply yourself: ${name(job)}`, detail: why, applicationId: app.id, dedupe: `manual:${app.id}`, payload: { url: applyUrl(job) } });
}

interface GhField { name: string; type: string; values?: { label: string }[] }
interface GhQuestion { label: string; required: boolean | null; fields: GhField[] }
/** Greenhouse publishes each job's form, so no browser is needed to read it */
export function greenhouseFields(questions: GhQuestion[]): Field[] {
  return questions.flatMap((q) => {
    // "Resume" comes as an upload plus a paste box: only the upload is used
    const file = q.fields.find((f) => f.type === "input_file"), f = file ?? q.fields.find((x) => x.type !== "input_hidden");
    if (!f) return [];
    const type = ({ input_file: "file", textarea: "textarea", multi_value_single_select: "select", multi_value_multi_select: "multiselect" } as const)[f.type as "textarea"] ?? "text";
    return [{ key: f.name.replace(/\[\]$/, ""), label: htmlToText(q.label), type, required: Boolean(q.required), options: (f.values ?? []).map((v) => v.label) }];
  });
}

/** Step 1: learn what the form asks, answer what is certain, and queue the rest for Claude */
export async function prepare(env: Env, app: AppRow): Promise<void> {
  if (!await moveApp(env, app.id, "queued", "preparing")) return;
  app = (await getApp(env, app.id))!;
  const job = (await getJob(env, app.job_id))!;
  try {
    const [profile, settings] = await Promise.all([getProfile(env), getSettings(env)]);
    if (!profile?.confirmed) throw new Error("Confirm your profile first");
    if (!app.resume_id) {
      const resume = await defaultResume(env);
      if (!resume) throw new Error("Upload a resume first");
      await updateApp(env, app.id, { resume_id: resume.id });
    }
    if (!FILLABLE.includes(job.kind)) {
      const why = job.url.includes("linkedin.com") ? "LinkedIn does not allow bots, so open the job and apply there yourself."
        : "The agent can't fill in this site's form. Apply there yourself.";
      return await manual(env, app, job, why);
    }

    if (job.kind === "workday") return await prepareWorkday(env, app, job);

    let fields = parseFields(app);
    if (!fields.length) {
      if (job.kind === "greenhouse") {
        const slash = job.external_id.lastIndexOf("/");
        const post = await getJson<{ questions?: GhQuestion[] }>(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(job.external_id.slice(0, slash))}/jobs/${job.external_id.slice(slash + 1)}?questions=true`);
        fields = greenhouseFields(post.questions ?? []);
      } else {
        const read = await browser.readFields(env, job);
        if ("blocker" in read) return await manual(env, app, job, `${read.blocker.message}. The agent stopped there.`);
        fields = read.fields.map(({ key, label, type, required, options }) => ({ key, label, type, required, options }));
      }
      if (!fields.length) return await manual(env, app, job, "The agent could not find the application form on the page.");
      await updateApp(env, app.id, { fields: JSON.stringify(fields), last_step: "read the form" });
    }

    const library = await savedAnswers(env);
    const r = resolve(fields, parseAnswers(app), profile.value, library, job.company);
    await updateApp(env, app.id, { answers: JSON.stringify(r.answers), last_step: "filled in known answers" });
    if (!r.askClaude.length) return await finishPreparing(env, app, job, fields, r.answers);

    await askClaude(env, app, job, r.askClaude, profile.value, settings);
  } catch (e) {
    await retryOrFail(env, (await getApp(env, app.id))!, "queued", errorText(e));
  }
}

const savedAnswers = async (env: Env) => (await env.DB.prepare("SELECT question_key, company, value FROM answers").all<LibraryAnswer>()).results;

async function askClaude(env: Env, app: AppRow, job: JobRow, questions: Field[], profile: Profile, settings: Settings) {
  const { contact, workAuthorization: _w, ...candidate } = profile;
  await think(env, "answer", app.id, {
    candidate: { ...candidate, city: contact.city },
    approvedAnswers: (await env.DB.prepare("SELECT question, value FROM answers WHERE company = '' ORDER BY updated_at DESC LIMIT 60").all<{ question: string; value: string }>()).results.filter((a) => !isSensitive(a.question)),
    writingNotes: settings.writingNotes,
    job: { company: job.company, title: job.title, description: job.description?.slice(0, 20_000) ?? "" },
    questions: questions.map((f) => ({ key: f.key, question: f.label, type: f.type, required: f.required, options: f.options })),
  });
  await moveApp(env, app.id, "preparing", "thinking", `${questions.length} questions for Claude`);
}

/** Goes through a Workday form with everything known so far, and adds what it finds to fields and answers */
async function walkWorkday(env: Env, page: Page, app: AppRow, job: JobRow, resume: Awaited<ReturnType<typeof loadResume>>) {
  const [profile, library, settings] = await Promise.all([getProfile(env), savedAnswers(env), getSettings(env)]);
  const answers = parseAnswers(app), before = parseFields(app);
  const today = new Intl.DateTimeFormat("en-US", { timeZone: settings.timezone, month: "numeric", day: "numeric", year: "numeric" }).format(now());
  const form = new Map(before.map((f) => [f.key, f]));
  const w = await wizard.walk(page, {
    profile: profile!.value, resume, today,
    decide: (fields) => {
      fields.forEach((f) => form.set(f.key, f));
      // The whole form so far, because an address is split differently next to other boxes
      const known = resolve([...form.values()], answers, profile!.value, library, job.company).answers;
      for (const f of fields) if (known[f.key]) answers[f.key] = known[f.key]!;
      return known;
    },
    suggest: (key, value) => { answers[key] ??= { value, source: "profile", kind: "fact" }; },
  });
  for (const f of w.fields) form.set(f.key, f);
  for (const key of w.refused) delete answers[key];
  for (const key of form.keys()) if (w.gone(key)) { form.delete(key); delete answers[key]; }
  const fields = [...form.values()];
  await updateApp(env, app.id, { fields: JSON.stringify(fields), answers: JSON.stringify(answers), last_step: w.at === "review" ? "reached the last page" : "went through part of the form" });
  if (w.at === "review" || w.at === "open") await saveCookies(env, hostOf(job), page);
  // An optional question is put to Claude once. One it left open, or an answer the form refused, goes to Alex.
  const fresh = resolve(fields.filter((f) => !w.refused.includes(f.key) && (f.required || !before.some((b) => b.key === f.key))), answers, profile!.value, library, job.company).askClaude;
  return { w, fields, answers, fresh, profile: profile!.value, settings };
}

/** Workday stopped short of its last page: a person signs in, answers, or takes over */
async function workdayStop(env: Env, app: AppRow, job: JobRow, w: Walk) {
  if (w.at === "signed_out") {
    if (await askToSignIn(env, app, job) === "refused") await manual(env, app, job, "Workday asked for a sign-in again right after you signed in.");
  } else if (w.at === "applied") {
    if (await moveApp(env, app.id, app.status, "unverified", w.message)) await addAction(env, { kind: "verify", title: `Applied already? ${name(job)}`, detail: `${w.message}. The agent will not send another.`, applicationId: app.id, dedupe: `verify:${app.id}`, payload: { url: job.url } });
  } else await manual(env, app, job, `${w.message}. The agent stopped there, and Workday keeps what was filled in.`);
}

async function prepareWorkday(env: Env, app: AppRow, job: JobRow) {
  app = (await getApp(env, app.id))!;
  const resume = await env.DB.prepare("SELECT * FROM resumes WHERE id = ?").bind(app.resume_id).first<ResumeRow>();
  if (!resume) throw new Error("The resume for this application is gone");
  const file = await loadResume(env, resume);
  await browser.withPage(env, async (page) => {
    const blocker = await browser.open(page, job);
    if (blocker) return await manual(env, app, job, `${blocker.message}. The agent stopped there.`);
    const r = await walkWorkday(env, page, app, job, file);
    if (r.w.at !== "signed_out") await updateApp(env, app.id, { screenshot_key: await saveScreenshot(env, page, app, "filled") });
    if (r.w.at !== "review" && r.w.at !== "open") return await workdayStop(env, app, job, r.w);
    if (r.fresh.length) return await askClaude(env, app, job, r.fresh, r.profile, r.settings);
    await finishPreparing(env, app, job, r.fields, r.answers, r.w.at === "review");
  }, await loadCookies(env, hostOf(job)));
}

/** Step 2: anything still open goes to Alex. A complete application waits for approval. */
export async function finishPreparing(env: Env, app: AppRow, job: JobRow, fields: Field[], answers: Answers, lastPage = job.kind !== "workday") {
  const saved = { fields: JSON.stringify(fields), answers: JSON.stringify(answers), last_step: "prepared the answers" };
  const open = fields.filter((f) => f.required && !answers[f.key]);
  if (open.length) {
    await moveApp(env, app.id, ["preparing", "thinking"], "needs_input", `${open.length} questions for you`, saved);
    for (const f of open) await askAlex(env, app, job, f);
    return;
  }
  if (!lastPage) { await moveApp(env, app.id, ["preparing", "thinking"], "queued", "On to the next page", { ...saved, attempts: 0, next_attempt_at: 0 }); return; }
  const settings = await getSettings(env);
  // An answer from Claude counts as known only after Alex has approved it once
  const allKnown = Object.values(answers).every((a) => a.source !== "ai");
  if (settings.approval === "known_answers" && allKnown) {
    await moveApp(env, app.id, ["preparing", "thinking"], "approved", NO_ASK, { ...saved, approved_at: now(), next_attempt_at: 0 });
    return;
  }
  await moveApp(env, app.id, ["preparing", "thinking"], "awaiting_approval", "", saved);
  await addAction(env, { kind: "approval", title: `Approve: ${name(job)}`, detail: `Score ${job.score ?? "not set"}. Check the answers before it goes out.`, applicationId: app.id, dedupe: `approval:${app.id}` });
}

async function askAlex(env: Env, app: AppRow, job: JobRow, f: Field, why?: string) {
  await addAction(env, { kind: "question", title: f.type === "file" ? `File needed: ${f.label}` : f.label || "Unlabelled question", detail: why ? `${name(job)}. ${why}` : name(job), applicationId: app.id, dedupe: `question:${app.id}:${f.key}`, payload: { key: f.key, field: f, url: applyUrl(job) } });
}

export const canSendToday = async (env: Env, s: Settings) => {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM applications WHERE submit_intent_at >= ?").bind(startOfDay(s.timezone)).first<{ n: number }>();
  return row!.n < s.maxApplicationsPerDay;
};

const approvedByAgent = async (env: Env, app: AppRow) =>
  (await env.DB.prepare("SELECT note FROM application_events WHERE application_id = ? AND to_status = 'approved' AND from_status != 'submitting' ORDER BY id DESC LIMIT 1").bind(app.id).first<{ note: string | null }>())?.note === NO_ASK;

/** Step 3: fill in the real form. Press submit only if this application was approved and sending is on. */
export async function submit(env: Env, app: AppRow): Promise<void> {
  const settings = await getSettings(env);
  let live = settings.submitMode === "live" || app.live === 1;
  if (app.submit_intent_at) return await unverified(env, app, "Submit was already pressed once");
  if (!app.approved_at || (live && !await canSendToday(env, settings))) return;
  const job = (await getJob(env, app.job_id))!;
  if (live && await approvedByAgent(env, app)) {
    // Alex has not looked at this one, and email may since have shown that Alex applied already
    if (await importing(env)) return await updateApp(env, app.id, { last_step: WAITING, next_attempt_at: now() + 2 * MINUTE });   // lets others go first
    const repeat = await alreadyApplied(env, job);
    if (repeat) {
      if (await moveApp(env, app.id, "approved", "awaiting_approval", repeat, { approved_at: null })) await addAction(env, { kind: "approval", title: `Applied already? ${name(job)}`, detail: `${repeat}. Approve it only if this is a different job.`, applicationId: app.id, dedupe: `approval:${app.id}` });
      return;
    }
    // Until one Workday application has gone through, Alex sees the filled-in form first
    if (job.kind === "workday" && !await env.DB.prepare("SELECT 1 FROM applications a JOIN jobs j ON j.id = a.job_id WHERE j.kind = 'workday' AND a.submit_intent_at IS NOT NULL AND a.submitted_at IS NOT NULL").first()) live = false;
  }
  if (!await moveApp(env, app.id, "approved", "submitting", live ? "" : "Filling in without sending")) return;
  app = (await getApp(env, app.id))!;
  try {
    const resume = await env.DB.prepare("SELECT * FROM resumes WHERE id = ?").bind(app.resume_id).first<ResumeRow>();
    if (!resume) throw new Error("The resume for this application is gone");
    const file = await loadResume(env, resume);
    await browser.withPage(env, (page) => fillAndSend(env, page, app, job, live, file), job.kind === "workday" ? await loadCookies(env, hostOf(job)) : undefined);
  } catch (e) {
    const fresh = (await getApp(env, app.id))!;
    if (fresh.status !== "submitting") return;
    if (fresh.submit_intent_at) await unverified(env, fresh, `Something went wrong after pressing submit: ${errorText(e)}`);
    else await retryOrFail(env, fresh, "approved", errorText(e));
  }
}

async function fillAndSend(env: Env, page: Page, app: AppRow, job: JobRow, live: boolean, file: Awaited<ReturnType<typeof loadResume>>) {
  const blocker = await browser.open(page, job);
  if (blocker) return await manual(env, app, job, `${blocker.message}. The agent stopped there.`);

  if (job.kind === "workday") {
    const r = await walkWorkday(env, page, app, job, file);
    if (r.w.at !== "signed_out") await updateApp(env, app.id, { screenshot_key: await saveScreenshot(env, page, app, "filled") });
    // Back to preparing: the questions changed since this was approved
    if (r.w.at === "open") { await moveApp(env, app.id, "submitting", "queued", "The form asked new questions", { approved_at: null, attempts: 0, next_attempt_at: 0 }); return; }
    if (r.w.at !== "review") return await workdayStop(env, app, job, r.w);
    // Anything Alex has not seen in the approved version needs a new look
    const seen = parseAnswers(app);
    if (Object.entries(r.answers).some(([k, a]) => JSON.stringify(seen[k]?.value) !== JSON.stringify(a.value) && a.source === "ai")) { await moveApp(env, app.id, "submitting", "queued", "Some answers changed", { approved_at: null, attempts: 0, next_attempt_at: 0 }); return; }
    return await send(env, page, app, job, live, workdaySubmit(page));
  }

  const fields = parseFields(app);
  const { missing, problems } = await fill(page, fields, parseAnswers(app), file);
  await updateApp(env, app.id, { screenshot_key: await saveScreenshot(env, page, app, "filled"), last_step: "filled in the form" });

  if (missing.length) {
    // The form asks something it didn't before
    const added = missing.filter((m) => !fields.some((f) => f.key === m.key)).map(({ key, label, type, required: _r, options }: PageField) => ({ key, label, type, required: true, options }));
    await moveApp(env, app.id, "submitting", "needs_input", "The form asked new questions", { fields: JSON.stringify([...fields, ...added]), approved_at: null });
    for (const m of missing) await askAlex(env, app, job, { key: m.key, label: m.label, type: m.type, required: true, options: m.options }, "This question appeared when the form was filled in.");
    return;
  }
  if (problems.length) return await manual(env, app, job, `Some answers could not be entered: ${problems.map((p) => `${p.field.label || p.field.key} (${p.message})`).join("; ")}`);
  const late = await findBlocker(page);
  if (late) return await manual(env, app, job, `${late.message}. The agent stopped there.`);
  await send(env, page, app, job, live, submitButton(page));
}

/** The form is complete. Stops there on a test run, and otherwise presses submit once. */
async function send(env: Env, page: Page, app: AppRow, job: JobRow, live: boolean, button: Locator) {
  if (await button.count() === 0) return await manual(env, app, job, "The agent could not find the submit button.");

  if (!live) {
    await moveApp(env, app.id, "submitting", "filled", "Filled in as a test. Not sent.");
    await addAction(env, { kind: "filled", title: `Filled in, not sent: ${name(job)}`, detail: "Look at the picture of the form, then send it or leave it.", applicationId: app.id, dedupe: `filled:${app.id}` });
    return;
  }

  // The point of no return. Only one caller can ever get past this line for an application.
  const intent = await env.DB.prepare("UPDATE applications SET submit_intent_at = ?1, last_step = 'pressed submit' WHERE id = ?2 AND submit_intent_at IS NULL AND status = 'submitting'").bind(now(), app.id).run();
  if (!intent.meta.changes) return;
  const { result, posted } = await pressSubmit(page, button);
  await updateApp(env, app.id, { screenshot_key: await saveScreenshot(env, page, app, "after") });

  if (result === "sent") {
    await moveApp(env, app.id, "submitting", "submitted", "The site confirmed it", { submitted_at: now(), error: null });
    await closeActions(env, app.id);
  } else if (result === "not_sent" && !posted) {
    // The form itself refused and nothing left the browser, so this was not an application
    await env.DB.prepare("UPDATE applications SET submit_intent_at = NULL WHERE id = ?").bind(app.id).run();
    await manual(env, (await getApp(env, app.id))!, job, "The form did not accept some answers. Nothing was sent. The picture shows what it marked.");
  } else {
    const challenge = await findBlocker(page).catch(() => null);
    await unverified(env, (await getApp(env, app.id))!, challenge ? `${challenge.message} after submit was pressed` : "The site did not clearly confirm the application");
  }
}

/** One minute's worth of application work. Applications in flight count toward the daily limit. */
export async function applyStep(env: Env): Promise<number> {
  await recover(env);
  const settings = await getSettings(env);
  const due = now();
  const today = await env.DB.prepare("SELECT COUNT(DISTINCT application_id) AS n FROM application_events WHERE to_status = 'preparing' AND from_status = 'queued' AND at >= ?").bind(startOfDay(settings.timezone)).first<{ n: number }>();
  const { results: queued } = await env.DB.prepare(`SELECT a.* FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.status = 'queued' AND a.next_attempt_at <= ?
    ORDER BY j.priority DESC, j.score DESC, a.id LIMIT 3`).bind(due).all<AppRow>();
  let done = 0;
  for (const app of queued) {
    // Ones already started today may continue; new ones stop at the limit
    if (!app.last_step && !app.attempts && today!.n + done >= settings.maxApplicationsPerDay) break;
    await prepare(env, app); done++;
  }
  const { results: approved } = await env.DB.prepare("SELECT * FROM applications WHERE status = 'approved' AND next_attempt_at <= ? ORDER BY approved_at LIMIT 2").bind(due).all<AppRow>();
  for (const app of approved) { await submit(env, app); done++; }
  return done;
}

/** Saves an answer from Alex, and remembers it if asked */
export async function remember(env: Env, question: string, value: string | string[], company = "") {
  await env.DB.prepare("INSERT INTO answers (question, question_key, company, value, updated_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (question_key, company) DO UPDATE SET value = ?4, updated_at = ?5")
    .bind(question, norm(question), norm(company), JSON.stringify(value), now()).run();
}
