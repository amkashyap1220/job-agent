/** Matching employer email to applications. The agent reads and suggests; Alex replies from Gmail. */
import { z } from "zod";
import { addApplied, findApplied, nameRole } from "./applied";
import { addAction, closeActions, getApp, log, moveApp, updateApp } from "./db";
import { addLead } from "./discovery";
import type { Env } from "./env";
import { IMPORT_QUERY, newMail, QUERY, type Mail } from "./gmail";
import { RejectedAnswer, think, type Work } from "./queue";
import { DAY, now, quoted } from "./util";

const KINDS = ["confirmation", "recruiter", "interview", "assessment", "rejection", "offer", "job_alert", "other"] as const;
type Kind = (typeof KINDS)[number];

const Base = z.object({
  kind: z.enum(KINDS).describe("recruiter: a person reaching out or asking something. job_alert: a list of job ads. other: anything not about a job search."),
  applicationId: z.number().int().nullable().describe("The id from applications this email is about, or null if none clearly fits"),
  candidateApplied: z.boolean().describe("true only if the email itself shows the candidate applied for this job, for example by thanking them for applying or turning them down. false for ads, invitations to apply and first contact from a recruiter."),
  company: z.string().describe("The employer, copied from the email. Not the job site or the hiring software. Empty if not named."),
  role: z.string().describe("The job title, copied from the email without location or job number. Empty if not named."),
  confidence: z.enum(["high", "medium", "low"]).describe("high only if the email says it outright and the company and role clearly fit"),
  evidence: z.string().describe("The sentence from the email that shows its kind, copied exactly"),
  summary: z.string().describe("One or two plain sentences, with any date, time or deadline"),
  needsReply: z.boolean(),
});
const Reading = Base.extend({
  suggestedReply: z.string().describe("A short draft if a reply is needed, otherwise empty. Do not accept, decline or promise anything, or state facts that are not in the email."),
  jobs: z.array(z.object({ title: z.string(), company: z.string(), location: z.string(), url: z.string() })).max(40).describe("For a job_alert: each job listed. Otherwise empty."),
});
const Import = z.object({ readings: z.array(Base.extend({ emailId: z.string() })).describe("One entry for each email") });

/** What an email of each kind means for an application's status */
const NEXT: Partial<Record<Kind, { to: string; from: string[] }>> = {
  confirmation: { to: "submitted", from: ["unverified", "manual"] },
  assessment: { to: "assessment", from: ["submitted", "unverified", "manual"] },
  interview: { to: "interview", from: ["submitted", "assessment", "unverified", "manual"] },
  offer: { to: "offer", from: ["submitted", "assessment", "interview", "unverified", "manual"] },
  rejection: { to: "rejected", from: ["submitted", "assessment", "interview", "unverified", "manual"] },
};
const TITLES: Partial<Record<Kind, string>> = { recruiter: "Recruiter message", interview: "Interview request", assessment: "Assessment to complete", offer: "Job offer" };

/** Not sent by the agent. An exact match in email means Alex applied some other way. */
const PENDING = ["queued", "sign_in", "needs_input", "awaiting_approval", "approved", "filled", "failed"];
const IMPORT_DAYS = 61, BATCH = 10;

export async function readMail(env: Env): Promise<string> {
  const t = now();
  await env.DB.prepare("INSERT INTO mail_sync (id, since) VALUES (1, ?) ON CONFLICT DO NOTHING").bind(t - IMPORT_DAYS * DAY).run();
  const sync = (await env.DB.prepare("SELECT since, imported FROM mail_sync").first<{ since: number; imported: number }>())!;
  const { mail, left } = await newMail(env, sync.imported ? QUERY : IMPORT_QUERY, sync.since, async (ids) => {
    const known = new Set<string>();
    for (let i = 0; i < ids.length; i += 90) {
      const part = ids.slice(i, i + 90);
      const rows = await env.DB.prepare(`SELECT id FROM emails WHERE id IN (${part.map(() => "?").join(",")})`).bind(...part).all<{ id: string }>();
      rows.results.forEach((r) => known.add(r.id));
    }
    return known;
  });
  // The first pass can be hundreds of emails, so Claude reads those several at a time
  const size = sync.imported ? 1 : BATCH;
  for (let i = 0; i < mail.length; i += size) {
    const part = mail.slice(i, i + size), show = (m: Mail, length: number) => ({ from: m.from, subject: m.subject, receivedAt: new Date(m.receivedAt).toISOString(), text: m.text.slice(0, length) });
    // The queue entry first: if this stops halfway, the email is simply read again
    if (sync.imported) await think(env, "email", part[0]!.id, show(part[0]!, 12_000));
    else await think(env, "import", part[0]!.id, { emails: part.map((m) => ({ id: m.id, ...show(m, 4000) })) });
    await env.DB.batch(part.map((m) => env.DB.prepare("INSERT INTO emails (id, thread_id, sender, subject, received_at, kind, created_at) VALUES (?, ?, ?, ?, ?, 'unread', ?) ON CONFLICT DO NOTHING").bind(m.id, m.threadId, m.from, m.subject, m.receivedAt, now())));
  }
  // Two days of overlap, because mail can turn up late. Emails already read are skipped.
  if (left) await env.DB.prepare("UPDATE mail_sync SET behind = 1").run();
  else await env.DB.prepare("UPDATE mail_sync SET behind = 0, imported = 1, since = ?").bind(t - 2 * DAY).run();
  return `${mail.length} new emails${left ? `, ${left} still to fetch` : ""}`;
}

/** What Claude can match an email to. Looked up when Claude takes the work, so earlier emails count. */
export const candidates = async (env: Env) => (await env.DB.prepare(`SELECT a.id, j.company, j.title, a.status, date(COALESCE(a.submitted_at, a.created_at) / 1000, 'unixepoch') AS date
  FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.status IN ('submitted', 'assessment', 'interview', 'offer', 'unverified', 'manual') AND a.updated_at > ? ORDER BY a.updated_at DESC LIMIT 200`).bind(now() - 180 * DAY).all()).results;

const HOW = `"Unfortunately we are moving forward with other candidates" is a rejection. An automatic "we received your application" or "your application was sent" is a confirmation. If two applications could fit, use null for applicationId.`;

export const emailWork: Work<typeof Reading> = {
  instructions: `Read one email and say what it means for the candidate's job search. ${HOW}`,
  schema: Reading,
  async apply(env, ref, r, input) {
    if (r.kind === "job_alert") {
      let added = 0;
      for (const j of r.jobs) if (/^https:\/\//.test(j.url) && await addLead(env, j)) added++;
      if (added) await log(env, "found jobs in an alert email", `${added} new`);
    }
    await applyReading(env, ref, r, input as unknown as Shown, offered(input));
  },
};

/** The first pass over the last two months */
export const importWork: Work<typeof Import> = {
  instructions: `Read each email and say what it means for the candidate's job search. Many are about jobs the candidate applied to by hand. ${HOW} Return one entry for each email, with its id as emailId.`,
  schema: Import,
  async apply(env, _ref, answer, input) {
    const emails = input.emails as (Shown & { id: string })[];
    const missing = emails.filter((e) => !answer.readings.some((r) => r.emailId === e.id));
    if (missing.length) throw new RejectedAnswer(`Missing an entry for: ${missing.map((e) => e.id).join(", ")}`);
    const read = emails.map((e) => ({ e, r: answer.readings.find((r) => r.emailId === e.id)! }));
    // Emails that show an application first, so the others have something to match
    for (const { e, r } of read.sort((a, b) => Number(b.r.candidateApplied) - Number(a.r.candidateApplied))) await applyReading(env, e.id, r, e, offered(input));
  },
};

interface Shown { from?: string; subject: string; text: string }
const offered = (input: Record<string, unknown>) => new Set((input.applications as { id: number }[] | undefined ?? []).map((a) => a.id));

async function applyReading(env: Env, id: string, r: z.infer<typeof Base> & { suggestedReply?: string }, shown: Shown, offeredIds: Set<number>) {
  const email = await env.DB.prepare("SELECT * FROM emails WHERE id = ?").bind(id).first<{ thread_id: string; subject: string; received_at: number; kind: string }>();
  if (!email || email.kind !== "unread") return;
  const step = NEXT[r.kind], source = `${shown.from ?? ""}\n${shown.subject}\n${shown.text}`;
  const link = `https://mail.google.com/mail/u/0/#all/${email.thread_id}`;
  // Only names and words that are really in the email count
  const company = quoted(r.company, source) ? r.company.trim() : "", role = quoted(r.role, source) ? r.role.trim() : "";
  let sure = r.confidence === "high" && quoted(r.evidence, source);

  // Only applications Claude was shown
  let app = r.applicationId !== null && offeredIds.has(r.applicationId) ? await getApp(env, r.applicationId) : null;
  let from = step?.from ?? [], several = false, added = false;
  if (!app && step && company && (r.candidateApplied || role)) {
    const match = await findApplied(env, company, role);
    several = match.several; app = match.app;
    if (app && match.exact && r.candidateApplied) from = [...from, ...PENDING];
    // An email that doesn't show Alex applied has to name the exact job
    if (app && (!match.sure || (!r.candidateApplied && !match.exact))) sure = false;
    if (!app && !several && sure && r.candidateApplied) {
      app = await addApplied(env, { company, role, status: step.to, at: email.received_at, url: link, note: r.summary });
      added = Boolean(app);
    }
  }
  if (app && role && company && sure) await nameRole(env, app, company, role);

  await env.DB.prepare("UPDATE emails SET kind = ?, summary = ?, confidence = ?, application_id = ?, suggested_reply = ? WHERE id = ?")
    .bind(r.kind, r.summary, r.confidence, app?.id ?? null, r.suggestedReply || null, id).run();

  let moved = added;
  if (sure && app && step && !added) {
    const byHand = PENDING.includes(app.status) || app.status === "manual" ? { by_hand: 1 } : {};
    moved = await moveApp(env, app.id, from, step.to, r.summary, { ...byHand, ...(app.submitted_at ? {} : { submitted_at: r.kind === "confirmation" ? email.received_at : app.submit_intent_at ?? email.received_at }) }, "agent", email.received_at);
    if (moved) await closeActions(env, app.id);
    // A later email was read first: the confirmation has the real date
    if (r.kind === "confirmation" && app.by_hand && app.submitted_at && email.received_at < app.submitted_at) await updateApp(env, app.id, { submitted_at: email.received_at });
  }

  const about = { detail: r.summary, emailId: id, ...(app ? { applicationId: app.id } : {}), payload: { url: link, suggestedReply: r.suggestedReply, suggestedStatus: step?.to, ...(app && !moved && from.includes(app.status) ? { unsure: true } : {}) } };
  // A second email saying the same thing, such as a reminder, isn't a second to-do
  const told = async (kind: string, title: string) => Boolean(await env.DB.prepare("SELECT 1 FROM action_items WHERE status = 'open' AND kind = ? AND title = ? AND application_id IS ? AND email_id IS NOT NULL").bind(kind, title, app?.id ?? null).first());
  const tell = async (kind: string, title: string) => { if (!await told(kind, title)) await addAction(env, { kind, title, ...about, dedupe: `email:${id}` }); };
  // Nobody needs a to-do about an interview request from last month
  const recent = email.received_at > now() - 14 * DAY, asks = TITLES[r.kind];
  if (recent && asks) await tell(r.kind, `${asks}: ${email.subject}`);
  else if (recent && r.needsReply && !["job_alert", "other"].includes(r.kind)) await tell("recruiter", `Needs a reply: ${email.subject}`);
  if (moved || !step || (recent && asks)) return;

  // A likely but uncertain change is a question for Alex, not a status change
  const ask = (title: string, more = {}) => addAction(env, { kind: "status_check", title, ...about, payload: { ...about.payload, ...more }, dedupe: `status:${id}` });
  if (app) { if (from.includes(app.status)) await ask(`Is this a ${r.kind}? ${email.subject}`); }
  else if (r.candidateApplied && company && !several) await ask(`Did you apply here? ${role ? `${role} at ` : ""}${company}`, { add: { company, role, status: step.to, at: email.received_at } });
  else if (several || r.kind === "rejection") await ask(`Which application is this ${r.kind} for? ${email.subject}`);
}
