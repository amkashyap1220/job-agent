/** Which jobs fit: cheap rules first, then Claude checks each requirement, and code adds up the score. */
import { z } from "zod";
import { getJob, getProfile, getSettings, log, type JobRow } from "./db";
import type { Assessment, Profile, Requirement, Settings } from "./schema";
import type { Work } from "./queue";
import { norm, now, quoted } from "./util";

const hasWords = (haystack: string, needle: string) => {
  const h = ` ${norm(haystack)} `;
  return norm(needle).split(" ").every((w) => h.includes(` ${w} `));
};
export const titleMatches = (title: string, s: Settings) => s.titles.some((t) => hasWords(title, t));

/** Why a job is ruled out before Claude looks at it, or null. Unknown facts never rule a job out. */
export function ruledOut(job: Pick<JobRow, "company" | "title" | "location" | "remote" | "salary_max">, s: Settings): string | null {
  if (s.excludeCompanies.some((c) => norm(c) === norm(job.company))) return "Company is on your exclude list";
  const word = s.excludeKeywords.find((k) => hasWords(job.title, k));
  if (word) return `Title contains “${word}”`;
  if (s.salaryMin !== null && job.salary_max !== null && job.salary_max < s.salaryMin) return "Pay is below your minimum";
  const remote = job.remote === 1 || /\bremote\b/i.test(job.location);
  if (s.remote === "remote_only" && !remote && (job.remote === 0 || job.location)) return "Not remote";
  if (s.remote === "remote_or_listed" && !remote && job.location && s.locations.length && !s.locations.some((l) => ` ${norm(job.location)} `.includes(` ${norm(l)} `))) return "Outside your locations";
  return null;
}

/** Everything the profile says, as one text to check quotes against */
export function profileText(p: Profile): string {
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(p);
  return out.join("\n");
}

const Score = z.object({
  summary: z.string().describe("Two plain sentences: what the job is and how well the candidate fits"),
  requirements: z.array(z.object({
    requirement: z.string().describe("Short, from the job post"),
    importance: z.enum(["must", "nice"]),
    met: z.enum(["yes", "partial", "no"]),
    evidence: z.string().describe("Words copied exactly from the candidate profile that show it, or an empty string"),
  })).min(1).max(25),
  concerns: z.array(z.string()).describe("Anything the candidate should know, such as a clearance or heavy travel"),
  preferenceConflicts: z.array(z.string()).describe("Clear conflicts between the job post and the candidate's preferences. Leave out anything the post does not state."),
});

/** Must-haves count three times as much. A “yes” without a real quote from the profile counts as partial. */
export function scoreOf(requirements: Requirement[], profile: string): { score: number; requirements: Requirement[] } {
  const checked = requirements.map((r) => (r.met === "yes" && !quoted(r.evidence, profile) ? { ...r, met: "partial" as const, evidence: "" } : r));
  let got = 0, of = 0;
  for (const r of checked) {
    const weight = r.importance === "must" ? 3 : 1;
    of += weight;
    got += weight * { yes: 1, partial: 0.5, no: 0 }[r.met];
  }
  return { score: of ? Math.round((got / of) * 100) : 0, requirements: checked };
}

export const scoreWork: Work<typeof Score> = {
  instructions: `Compare one job post with one candidate. List each qualification the post asks for and say whether the candidate profile shows it.
Judge only by what the profile says. Do not assume skills it does not mention. Years of experience count only if the listed dates add up.
Do not give a score: it is calculated from your list.`,
  schema: Score,
  async apply(env, ref, answer) {
    const job = await getJob(env, Number(ref));
    if (!job || !["scoring", "applying"].includes(job.status)) return;
    const [settings, profile] = await Promise.all([getSettings(env), getProfile(env)]);
    if (!profile) return;
    const { score, requirements } = scoreOf(answer.requirements, profileText(profile.value));
    const assessment: Assessment = { ...answer, requirements };
    // For a job Alex applied to, only the list of requirements is wanted
    if (job.status === "applying") { if (job.description) await env.DB.prepare("UPDATE jobs SET score = ?, assessment = ?, scored_at = ? WHERE id = ?").bind(score, JSON.stringify(assessment), now(), job.id).run(); return; }
    const conflict = answer.preferenceConflicts[0];
    const good = score >= settings.minScore && !conflict;
    await env.DB.prepare("UPDATE jobs SET status = ?, reason = ?, score = ?, assessment = ?, scored_at = ? WHERE id = ? AND status = 'scoring'")
      .bind(good ? "recommended" : "low_match", good ? null : conflict ?? `Score is below your minimum of ${settings.minScore}`, score, JSON.stringify(assessment), now(), job.id).run();
    await log(env, "scored a job", `${job.title} at ${job.company}: ${score}`);
  },
};

export const scoreInput = (job: JobRow, profile: Profile, s: Settings) => {
  const { contact, ...rest } = profile;   // Claude doesn't need the phone number to judge a fit
  return {
    candidate: { ...rest, city: contact.city, state: contact.state },
    preferences: { titles: s.titles, locations: s.locations, remote: s.remote, minimumSalary: s.salaryMin, avoid: s.excludeKeywords },
    job: { company: job.company, title: job.title, location: job.location, remote: job.remote === null ? "not stated" : Boolean(job.remote), pay: job.salary_min || job.salary_max ? [job.salary_min, job.salary_max] : "not stated", description: job.description!.slice(0, 30_000) },
  };
};
