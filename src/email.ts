/** Matching employer email to applications. The agent reads and suggests; Alex replies from Gmail. */
import { z } from "zod";
import { addAction, closeActions, getApp, log, moveApp } from "./db";
import { addLead } from "./discovery";
import type { Env } from "./env";
import { newMail } from "./gmail";
import { think, type Work } from "./queue";
import { DAY, now, quoted } from "./util";

const KINDS = ["confirmation", "recruiter", "interview", "assessment", "rejection", "offer", "job_alert", "other"] as const;
type Kind = (typeof KINDS)[number];

const Reading = z.object({
  kind: z.enum(KINDS).describe("recruiter: a person reaching out or asking something. job_alert: a list of job ads. other: anything not about a job search."),
  applicationId: z.number().int().nullable().describe("The id from applications this email is about, or null if none clearly fits"),
  confidence: z.enum(["high", "medium", "low"]).describe("high only if the email says it outright and the company and role clearly fit"),
  evidence: z.string().describe("The sentence from the email that shows its kind, copied exactly"),
  summary: z.string().describe("One or two plain sentences, with any date, time or deadline"),
  needsReply: z.boolean(),
  suggestedReply: z.string().describe("A short draft if a reply is needed, otherwise empty. Do not accept, decline or promise anything, or state facts that are not in the email."),
  jobs: z.array(z.object({ title: z.string(), company: z.string(), location: z.string(), url: z.string() })).max(40).describe("For a job_alert: each job listed. Otherwise empty."),
});

/** What an email of each kind means for an application's status */
const NEXT: Partial<Record<Kind, { to: string; from: string[] }>> = {
  confirmation: { to: "submitted", from: ["unverified", "manual"] },
  assessment: { to: "assessment", from: ["submitted", "unverified", "manual"] },
  interview: { to: "interview", from: ["submitted", "assessment", "unverified", "manual"] },
  offer: { to: "offer", from: ["submitted", "assessment", "interview", "unverified", "manual"] },
  rejection: { to: "rejected", from: ["submitted", "assessment", "interview", "unverified", "manual"] },
};
const TITLES: Partial<Record<Kind, string>> = { recruiter: "Recruiter message", interview: "Interview request", assessment: "Assessment to complete", offer: "Job offer" };

export async function readMail(env: Env): Promise<string> {
  const first = !await env.DB.prepare("SELECT 1 FROM emails LIMIT 1").first();
  const mail = await newMail(env, first ? 14 : 4, async (ids) => {
    const known = new Set<string>();
    for (let i = 0; i < ids.length; i += 90) {
      const part = ids.slice(i, i + 90);
      const rows = await env.DB.prepare(`SELECT id FROM emails WHERE id IN (${part.map(() => "?").join(",")})`).bind(...part).all<{ id: string }>();
      rows.results.forEach((r) => known.add(r.id));
    }
    return known;
  });
  for (const m of mail) {
    // The queue entry first: if this stops halfway, the email is simply read again
    await think(env, "email", m.id, { from: m.from, subject: m.subject, receivedAt: new Date(m.receivedAt).toISOString(), text: m.text, applications: await candidates(env) });
    await env.DB.prepare("INSERT INTO emails (id, thread_id, sender, subject, received_at, kind, created_at) VALUES (?, ?, ?, ?, ?, 'unread', ?) ON CONFLICT DO NOTHING").bind(m.id, m.threadId, m.from, m.subject, m.receivedAt, now()).run();
  }
  return `${mail.length} new emails`;
}

const candidates = async (env: Env) => (await env.DB.prepare(`SELECT a.id, j.company, j.title, a.status, date(COALESCE(a.submitted_at, a.created_at) / 1000, 'unixepoch') AS date
  FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.status IN ('submitted', 'assessment', 'interview', 'offer', 'unverified', 'manual') AND a.updated_at > ? ORDER BY a.updated_at DESC LIMIT 200`).bind(now() - 180 * DAY).all()).results;

export const emailWork: Work<typeof Reading> = {
  instructions: `Read one email and say what it means for the candidate's job search. "Unfortunately we are moving forward with other candidates" is a rejection. An automatic "we received your application" is a confirmation. If two applications could fit, use null for applicationId.`,
  schema: Reading,
  async apply(env, ref, r, input) {
    const email = await env.DB.prepare("SELECT * FROM emails WHERE id = ?").bind(ref).first<{ thread_id: string; subject: string; sender: string; received_at: number }>();
    if (!email) return;
    if (r.kind === "job_alert") {
      let added = 0;
      for (const j of r.jobs) if (/^https:\/\//.test(j.url) && await addLead(env, j)) added++;
      if (added) await log(env, "found jobs in an alert email", `${added} new`);
    }
    // Only applications we offered, only with words that are really in the email
    const offered = (input.applications as { id: number }[]).some((a) => a.id === r.applicationId);
    const app = offered && r.applicationId ? await getApp(env, r.applicationId) : null;
    const sure = Boolean(app) && r.confidence === "high" && quoted(r.evidence, `${input.subject as string}\n${input.text as string}`);

    await env.DB.prepare("UPDATE emails SET kind = ?, summary = ?, confidence = ?, application_id = ?, suggested_reply = ? WHERE id = ?")
      .bind(r.kind, r.summary, r.confidence, app?.id ?? null, r.suggestedReply || null, ref).run();

    const step = NEXT[r.kind];
    const link = `https://mail.google.com/mail/u/0/#all/${email.thread_id}`;
    const about = { detail: r.summary, emailId: ref, ...(app ? { applicationId: app.id } : {}), payload: { url: link, suggestedReply: r.suggestedReply, suggestedStatus: step?.to } };
    let moved = false;
    if (sure && app && step) {
      moved = await moveApp(env, app.id, step.from, step.to, r.summary, app.submitted_at ? {} : { submitted_at: r.kind === "confirmation" ? email.received_at : app.submit_intent_at ?? email.received_at });
      if (moved) await closeActions(env, app.id);
    }
    if (TITLES[r.kind]) {
      await addAction(env, { kind: r.kind, title: `${TITLES[r.kind]}: ${email.subject}`, ...about, dedupe: `email:${ref}` });
    } else if (r.needsReply && r.kind !== "job_alert" && r.kind !== "other") {
      await addAction(env, { kind: "recruiter", title: `Needs a reply: ${email.subject}`, ...about, dedupe: `email:${ref}` });
    }
    // A likely but uncertain change is a question for Alex, not a status change
    if (!moved && step && app && step.from.includes(app.status) && !TITLES[r.kind]) {
      await addAction(env, { kind: "status_check", title: `Is this a ${r.kind}? ${email.subject}`, ...about, dedupe: `status:${ref}` });
    } else if (r.kind === "rejection" && !app) {
      await addAction(env, { kind: "status_check", title: `Which application is this rejection for? ${email.subject}`, ...about, dedupe: `status:${ref}` });
    }
  },
};
