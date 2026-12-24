/** Reading job email, received and sent. Each email is matched to an application, and its people, dates and text are kept with it. */
import { z } from "zod";
import { addApplied, findApplied, nameRole } from "./applied";
import { People, savePeople } from "./contacts";
import { addAction, closeActions, getApp, getSettings, log, moveApp, updateApp, type AppRow } from "./db";
import { addLead } from "./discovery";
import type { Env } from "./env";
import { IMPORT_QUERY, newMail, peopleQuery, QUERY, readMessages, SENT_QUERY, type Mail } from "./gmail";
import { RejectedAnswer, think, type Work } from "./queue";
import { Schedule, saveSchedule } from "./schedule";
import { DAY, now, quoted } from "./util";

const KINDS = ["confirmation", "recruiter", "interview", "assessment", "rejection", "offer", "job_alert", "other"] as const;
type Kind = (typeof KINDS)[number];

const needsReply = z.boolean().describe("true if the sender expects an answer: a question, a request to confirm, accept, pick a time or send something. false for automatic mail that nobody reads replies to, and for tests done through a link.");
const Details = z.object({ needsReply, people: People, schedule: Schedule });
const About = z.object({
  applicationId: z.number().int().nullable().describe("The id from applications this email is about, or null if none clearly fits. Judge by the employer and the job, not by the sender's address: hiring software often sends on an employer's behalf."),
  company: z.string().describe("The employer, copied from the email. Not the job site or the hiring software. Empty if not named."),
  role: z.string().describe("The job title, copied from the email without location or job number. Empty if not named."),
  confidence: z.enum(["high", "medium", "low"]).describe("high only if the email says it outright and the company and role clearly fit"),
  evidence: z.string().describe("The sentence from the email that shows its kind, copied exactly"),
  summary: z.string().describe("One or two plain sentences, with any date, time or deadline"),
});
const Base = About.extend({
  kind: z.enum(KINDS).describe("recruiter: a person reaching out or asking something. job_alert: a list of job ads. other: anything not about a job search."),
  candidateApplied: z.boolean().describe("true only if the email itself shows the candidate applied for this job, for example by thanking them for applying or turning them down. false for ads, invitations to apply and first contact from a recruiter."),
  ...Details.shape,
});
const Reading = Base.extend({
  suggestedReply: z.string().describe("A short draft if a reply is needed, otherwise empty. Do not accept, decline or promise anything, or state facts that are not in the email."),
  jobs: z.array(z.object({ title: z.string(), company: z.string(), location: z.string(), url: z.string() })).max(40).describe("For a job_alert: each job listed. Otherwise empty."),
});
const Import = z.object({ readings: z.array(Base.extend({ emailId: z.string() })).describe("One entry for each email") });
const Sent = z.object({ readings: z.array(About.extend({
  emailId: z.string(),
  kind: z.enum(["application", "reply", "follow_up", "networking", "withdrawal", "other"]).describe("application: applying for a job by email. networking: asking someone at an employer, a recruiter or a professional contact for an introduction, a referral or news about a job, or answering them about it. withdrawal: taking an application back. other: not about the candidate's own job search, or only sharing a resume with a friend or relative for feedback, printing or safekeeping, or chatting with them about the search."),
  people: People,
})).describe("One entry for each email") });
const Again = z.object({ readings: z.array(Details.extend({ emailId: z.string() })).describe("One entry for each email") });

/** What an email of each kind means for an application's status. A job that went quiet can come back to life. */
const NEXT: Partial<Record<Kind, { to: string; from: string[] }>> = {
  confirmation: { to: "submitted", from: ["unverified"] },
  assessment: { to: "assessment", from: ["submitted", "unverified", "stale"] },
  interview: { to: "interview", from: ["submitted", "assessment", "unverified", "stale"] },
  offer: { to: "offer", from: ["submitted", "assessment", "interview", "unverified", "stale"] },
  rejection: { to: "rejected", from: ["submitted", "assessment", "interview", "unverified", "stale"] },
};
/** Raise this when the search changes, so the last two months are searched once more. mail_sync.sent holds the number of the last full search. */
const SEARCH = 3;
const IMPORT_DAYS = 61, BATCH = 10;

const show = (m: Mail, length: number) => ({ id: m.id, from: m.from, to: m.to, subject: m.subject, receivedAt: new Date(m.receivedAt).toISOString(), text: m.text.slice(0, length) });

export async function readMail(env: Env): Promise<string> {
  const t = now();
  await env.DB.prepare("INSERT INTO mail_sync (id, since) VALUES (1, ?) ON CONFLICT DO NOTHING").bind(t - IMPORT_DAYS * DAY).run();
  const sync = (await env.DB.prepare("SELECT since, imported, sent FROM mail_sync").first<{ since: number; imported: number; sent: number }>())!;
  const first = !sync.imported || sync.sent < SEARCH;
  const threads = new Set((await env.DB.prepare("SELECT DISTINCT thread_id FROM emails WHERE kind NOT IN ('other', 'job_alert')").all<{ thread_id: string }>()).results.map((r) => r.thread_id));
  const people = (await env.DB.prepare("SELECT DISTINCT lower(email) AS email FROM contacts WHERE email LIKE '%_@_%' ORDER BY id DESC LIMIT 60").all<{ email: string }>()).results.map((p) => p.email).filter((e) => /^[\w.+-]+@[\w.-]+$/.test(e));
  const { mail, left } = await newMail(env, [first ? IMPORT_QUERY : QUERY, SENT_QUERY, ...(people.length ? [peopleQuery(people)] : [])], first ? t - IMPORT_DAYS * DAY : sync.since, threads, async (ids) => {
    const known = new Set<string>();
    for (let i = 0; i < ids.length; i += 90) {
      const part = ids.slice(i, i + 90);
      const rows = await env.DB.prepare(`SELECT id FROM emails WHERE id IN (${part.map(() => "?").join(",")})`).bind(...part).all<{ id: string }>();
      rows.results.forEach((r) => known.add(r.id));
    }
    return known;
  });
  const { timezone } = await getSettings(env);
  const queue = async (kind: string, part: Mail[], length: number) => {
    // The queue entry first: if this stops halfway, the email is simply read again
    await think(env, kind, part[0]!.id, kind === "email" ? { ...show(part[0]!, length), timezone } : { emails: part.map((m) => show(m, length)), timezone });
    await env.DB.batch(part.map((m) => env.DB.prepare("INSERT INTO emails (id, thread_id, sender, recipient, direction, subject, received_at, invite, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'unread', ?) ON CONFLICT DO NOTHING")
      .bind(m.id, m.threadId, m.from, m.to, m.out ? "out" : "in", m.subject, m.receivedAt, m.invite, now())));
  };
  const got = mail.filter((m) => !m.out), sent = mail.filter((m) => m.out);
  // The first pass can be hundreds of emails, so Claude reads those several at a time
  if (first) for (let i = 0; i < got.length; i += BATCH) await queue("import", got.slice(i, i + BATCH), 6000);
  else for (const m of got) await queue("email", [m], 12_000);
  for (let i = 0; i < sent.length; i += BATCH) await queue("sent", sent.slice(i, i + BATCH), 6000);
  await readAgain(env, timezone);
  // Two days of overlap, because mail can turn up late. Emails already read are skipped.
  if (left) await env.DB.prepare("UPDATE mail_sync SET behind = 1").run();
  else await env.DB.prepare("UPDATE mail_sync SET behind = 0, imported = 1, sent = ?, since = ?").bind(SEARCH, t - 2 * DAY).run();
  return `${got.length} new emails and ${sent.length} you sent${left ? `, ${left} still to fetch` : ""}`;
}

/** Emails linked to an application whose text, people and dates were not collected when they were first read */
async function readAgain(env: Env, timezone: string) {
  const { results } = await env.DB.prepare("SELECT id FROM emails WHERE again = 1 AND kind != 'unread' ORDER BY received_at DESC LIMIT ?").bind(BATCH).all<{ id: string }>();
  if (!results.length) return;
  const mail = (await readMessages(env, results.map((r) => r.id))).sort((a, b) => a.receivedAt - b.receivedAt);
  if (mail.length) await think(env, "details", mail[0]!.id, { emails: mail.map((m) => show(m, 8000)), timezone });
  await env.DB.batch(results.map((r) => { const m = mail.find((x) => x.id === r.id); return env.DB.prepare("UPDATE emails SET again = 0, invite = ?1, recipient = COALESCE(?2, recipient), sender = COALESCE(?3, sender), subject = COALESCE(?4, subject) WHERE id = ?5").bind(m?.invite ?? null, m?.to ?? null, m?.from ?? null, m?.subject ?? null, r.id); }));
}

/** What Claude can match an email to. Looked up when Claude takes the work, so earlier emails count. */
export async function context(env: Env) {
  const applications = (await env.DB.prepare(`SELECT a.id, j.company, j.title, a.status, date(COALESCE(a.submitted_at, a.created_at) / 1000, 'unixepoch') AS date
    FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.status IN ('submitted', 'assessment', 'interview', 'offer', 'unverified', 'stale') AND a.updated_at > ? ORDER BY a.updated_at DESC LIMIT 200`).bind(now() - 180 * DAY).all()).results;
  const events = (await env.DB.prepare(`SELECT e.id, e.what, e.title, j.company, CASE WHEN e.fixed THEN strftime('%Y-%m-%dT%H:%MZ', e.starts_at / 1000, 'unixepoch') END AS startsAt, strftime('%Y-%m-%dT%H:%MZ', e.due_at / 1000, 'unixepoch') AS dueAt
    FROM events e LEFT JOIN applications a ON a.id = e.application_id LEFT JOIN jobs j ON j.id = a.job_id WHERE e.status = 'open' ORDER BY e.id DESC LIMIT 50`).all()).results;
  return { applications, events };
}

const HOW = `"Unfortunately we are moving forward with other candidates" is a rejection. An automatic "we received your application" or "your application was sent" is a confirmation. If two applications could fit, use null for applicationId.`;
interface Shown { id: string; from?: string; to?: string; subject: string; text: string }
interface EmailRow { id: string; thread_id: string; subject: string; received_at: number; kind: string; application_id: number | null; invite: string | null }
const ids = (input: Record<string, unknown>, list: "applications" | "events") => new Set((input[list] as { id: number }[] | undefined ?? []).map((a) => a.id));
const sourceOf = (s: Shown) => `${s.from ?? ""}\n${s.to ?? ""}\n${s.subject}\n${s.text}`;

/** Pairs each email with its entry, and sends the answer back if one is missing */
function pairs<T extends { emailId: string }>(input: Record<string, unknown>, readings: T[]): { e: Shown; r: T }[] {
  const emails = input.emails as Shown[], missing = emails.filter((e) => !readings.some((r) => r.emailId === e.id));
  if (missing.length) throw new RejectedAnswer(`Missing an entry for: ${missing.map((e) => e.id).join(", ")}`);
  return emails.map((e) => ({ e, r: readings.find((r) => r.emailId === e.id)! }));
}

export const emailWork: Work<typeof Reading> = {
  instructions: `Read one email and say what it means for the candidate's job search. ${HOW}`,
  schema: Reading,
  async apply(env, ref, r, input) {
    if (r.kind === "job_alert") {
      let added = 0;
      for (const j of r.jobs) if (/^https:\/\//.test(j.url) && await addLead(env, j)) added++;
      if (added) await log(env, "found jobs in an alert email", `${added} new`);
    }
    await applyReading(env, r, { ...(input as unknown as Shown), id: ref }, input);
  },
};

/** The first pass over the last two months */
export const importWork: Work<typeof Import> = {
  instructions: `Read each email and say what it means for the candidate's job search. Many are about jobs the candidate applied to by hand. ${HOW} Return one entry for each email, with its id as emailId.`,
  schema: Import,
  async apply(env, _ref, { readings }, input) {
    // Emails that show an application first, so the others have something to match
    for (const { e, r } of pairs(input, readings).sort((a, b) => Number(b.r.candidateApplied) - Number(a.r.candidateApplied))) await applyReading(env, r, e, input);
  },
};

/** Emails Alex wrote */
export const sentWork: Work<typeof Sent> = {
  instructions: `The candidate wrote these emails. Say for each whether it belongs to their own job search and which application it is about. Judge what an email is for by what it says, not by the kind of address it goes to: a friend can have a company address, and a referral can go to a private one. A resume sent with little or no text and no word of a job, a referral or an application is other. The application may have been discussed in another conversation, or with the employer under another address. people are the ones the candidate wrote to, never the candidate. Return one entry for each email, with its id as emailId.`,
  schema: Sent,
  async apply(env, _ref, { readings }, input) {
    for (const { e, r } of pairs(input, readings)) {
      const email = await emailRow(env, e.id);
      if (!email || email.kind !== "unread") continue;
      // Private mail that only looked related: nothing about it is kept
      if (r.kind === "other") { await env.DB.prepare("UPDATE emails SET kind = 'other', subject = '', recipient = '', sender = '' WHERE id = ?").bind(e.id).run(); continue; }
      const source = sourceOf(e), company = quoted(r.company, source) ? r.company.trim() : "", role = quoted(r.role, source) ? r.role.trim() : "";
      const sure = r.confidence === "high" && quoted(r.evidence, source);
      let app = await appFor(env, r.applicationId, ids(input, "applications"), email.thread_id);
      if (!app && company) app = (await findApplied(env, company, role)).app;
      if (!app && r.kind === "application" && company && sure) app = await addApplied(env, { company, role, status: "submitted", at: email.received_at, url: mailLink(email), note: r.summary });
      await env.DB.prepare("UPDATE emails SET kind = ?, summary = ?, confidence = ?, application_id = ?, body = ? WHERE id = ?").bind(r.kind, r.summary, r.confidence, app?.id ?? null, app ? e.text : null, e.id).run();
      if (!app) continue;
      await savePeople(env, app.id, r.people, source);
      if (r.kind === "withdrawal" && sure) await moveApp(env, app.id, ["submitted", "assessment", "interview", "offer", "unverified", "stale"], "withdrawn", r.summary, {}, "agent", email.received_at);
    }
  },
};

/** Collects the text, people and dates of emails that were read before the agent kept them */
export const detailsWork: Work<typeof Again> = {
  instructions: "Read each email and list its people and any interview, call, test or deadline it sets for the candidate. Return one entry for each email, with its id as emailId.",
  schema: Again,
  async apply(env, _ref, { readings }, input) {
    for (const { e, r } of pairs(input, readings)) {
      const email = await emailRow(env, e.id);
      if (email) await keep(env, email, r, e, email.application_id, ids(input, "events"));
    }
  },
};

const emailRow = (env: Env, id: string) => env.DB.prepare("SELECT * FROM emails WHERE id = ?").bind(id).first<EmailRow>();
const mailLink = (e: EmailRow) => `https://mail.google.com/mail/u/0/#all/${e.thread_id}`;

/** The application Claude named, if it was offered, or else the one the rest of the conversation is about */
async function appFor(env: Env, id: number | null, offeredIds: Set<number>, thread: string): Promise<AppRow | null> {
  if (id !== null && offeredIds.has(id)) return getApp(env, id);
  const { results } = await env.DB.prepare("SELECT DISTINCT application_id AS id FROM emails WHERE thread_id = ? AND application_id IS NOT NULL").bind(thread).all<{ id: number }>();
  return results.length === 1 ? getApp(env, results[0]!.id) : null;
}

async function keep(env: Env, email: EmailRow, r: z.infer<typeof Details>, shown: Shown, appId: number | null, events: Set<number>) {
  const app = appId ? await getApp(env, appId) : null;
  // Someone who was turned down, or a job already cleared, needs no copy
  const text = app && !app.cleared_at ? shown.text : null;
  await env.DB.prepare("UPDATE emails SET needs_reply = ?, body = ? WHERE id = ?").bind(Number(r.needsReply), text, email.id).run();
  if (text) await savePeople(env, app!.id, r.people, sourceOf(shown));
  await saveSchedule(env, email, app, r.schedule, sourceOf(shown), shown.from ?? "", events);
}

async function applyReading(env: Env, r: z.infer<typeof Base> & { suggestedReply?: string }, shown: Shown, input: Record<string, unknown>) {
  const email = await emailRow(env, shown.id);
  if (!email || email.kind !== "unread") return;
  const step = NEXT[r.kind], source = sourceOf(shown), link = mailLink(email);
  // Only names and words that are really in the email count
  const company = quoted(r.company, source) ? r.company.trim() : "", role = quoted(r.role, source) ? r.role.trim() : "";
  let sure = r.confidence === "high" && quoted(r.evidence, source);

  const related = !["job_alert", "other"].includes(r.kind);
  let app = related ? await appFor(env, r.applicationId, ids(input, "applications"), email.thread_id) : null;
  const from = step?.from ?? [];
  let several = false, added = false;
  if (!app && related && company && (r.candidateApplied || role)) {
    const match = await findApplied(env, company, role);
    several = match.several; app = match.app;
    // An email that doesn't show Alex applied has to name the exact job
    if (app && (!match.sure || (!r.candidateApplied && !match.exact))) sure = false;
    if (!app && !several && sure && step && r.candidateApplied) {
      app = await addApplied(env, { company, role, status: step.to, at: email.received_at, url: link, note: r.summary });
      added = Boolean(app);
    }
  }
  if (app && role && company && sure) await nameRole(env, app, company, role);

  await env.DB.prepare("UPDATE emails SET kind = ?, summary = ?, confidence = ?, application_id = ?, suggested_reply = ? WHERE id = ?")
    .bind(r.kind, r.summary, r.confidence, app?.id ?? null, r.suggestedReply || null, email.id).run();

  let moved = added;
  if (sure && app && step && !added) {
    moved = await moveApp(env, app.id, from, step.to, r.summary, { ...(app.submitted_at ? {} : { submitted_at: email.received_at }), ...(app.status === "stale" ? { cleared_at: null } : {}) }, "agent", email.received_at);
    if (moved) await closeActions(env, app.id);
    // A later email was read first: the confirmation has the real date
    if (r.kind === "confirmation" && app.submitted_at && email.received_at < app.submitted_at) await updateApp(env, app.id, { submitted_at: email.received_at });
  }
  if (related) await keep(env, email, r, shown, app?.id ?? null, ids(input, "events"));
  if (moved || !step) return;

  // A likely but uncertain change is a question for Alex, not a status change
  const ask = (title: string, more = {}) => addAction(env, { kind: "status_check", title, detail: r.summary, emailId: email.id, ...(app ? { applicationId: app.id } : {}), payload: { url: link, suggestedStatus: step.to, ...more }, dedupe: `status:${app?.id ?? `${company}|${role}`}:${step.to}` });
  if (app) { if (from.includes(app.status)) await ask(`Is this ${/^[aeiou]/.test(r.kind) ? "an" : "a"} ${r.kind}? ${email.subject}`); }
  else if (r.candidateApplied && company && !several) await ask(`Did you apply here? ${role ? `${role} at ` : ""}${company}`, { add: { company, role, status: step.to, at: email.received_at } });
  else if (several || r.kind === "rejection") await ask(`Which application is this ${r.kind} for? ${email.subject}`);
}

/** Emails that expect an answer and have none: nothing Alex sent since, in that conversation or about that job */
export const UNANSWERED = `FROM emails e LEFT JOIN applications a ON a.id = e.application_id LEFT JOIN jobs j ON j.id = a.job_id
  WHERE e.needs_reply = 1 AND e.direction = 'in' AND e.received_at > unixepoch() * 1000 - 45 * 86400000 AND COALESCE(a.status, '') NOT IN ('rejected', 'withdrawn', 'stale')
  AND NOT EXISTS (SELECT 1 FROM emails o WHERE o.received_at > e.received_at AND (o.thread_id = e.thread_id OR (o.application_id = e.application_id AND e.application_id IS NOT NULL))
    AND (o.direction = 'out' OR o.needs_reply = 1))`;
