/**
 * Fills in form answers, most certain source first:
 *   1. the confirmed profile, for plain facts like name and email
 *   2. answers Alex approved before
 *   3. Claude, which must quote the profile for every claim; the quote is checked here
 *   4. Alex, through an action item
 * Personal and legal questions never reach step 3.
 */
import { z } from "zod";
import { getApp, getJob, getProfile, parseAnswers, parseFields } from "./db";
import { profileText } from "./matching";
import { RejectedAnswer, type Work } from "./queue";
import type { Answer, Answers, Field, Profile } from "./schema";
import { norm, quoted, samePlace } from "./util";
import { finishPreparing } from "./workflow";

/** Only Alex answers these: identity, legal status, consent, money */
const SENSITIVE = /\b(gender|sex|sexual|race|racial|ethnic\w*|hispanic|latin[oax]?|veteran|military|disab\w*|pronouns?|age|birth|religio\w*|marital|pregnan\w*|criminal|convict\w*|felony|arrest\w*|background check|drug|clearance|citizen\w*|visa|sponsor\w*|authori[sz]ed|authori[sz]ation|eligible to work|right to work|salary|compensation|pay|agree|agreement|consent|certify|acknowledge\w*|attest|confirm|privacy|terms|signature|social security|ssn|non.?compete|relative|related to|referred|worked (?:for|at|here)|previously (?:worked|employed)|applied)\b/i;
/** Where Alex lives stays between the profile and the form: Claude never needs it */
const ADDRESS = /^((home|mailing|street|current|permanent|residential|postal|full|your) )*address( line)?( \d| one| two)?$|\b(zip|postal code|postcode)\b/;
export const isSensitive = (label: string) => SENSITIVE.test(label) || ADDRESS.test(norm(label));

const OTHER_COUNTRY = /\b(canad\w*|uk|united kingdom|brit\w*|eu|europe\w*|german\w*|france|french|ireland|irish|india|austral\w*|mexic\w*|spain|netherlands|poland|singapore|japan|brazil)\b/i;
const IN_US = /\b(united states|u\.?s\.?a?|america)(?=\W|$)/i;

/** Picks the option that means yes or no. Null if none or several do. */
function yesNo(field: Field, yes: boolean): string | null {
  if (!field.options.length) return field.type === "text" || field.type === "textarea" ? (yes ? "Yes" : "No") : null;
  const hits = field.options.filter((o) => norm(o).split(" ")[0] === (yes ? "yes" : "no"));
  return hits.length === 1 ? hits[0]! : null;
}
const pick = (field: Field, value: string) => (field.options.length ? field.options.find((o) => norm(o) === norm(value)) ?? field.options.find((o) => samePlace(field.label, o, value)) ?? null : value);

const LINE2 = /^((home|mailing|street|current|permanent) )?address( line)? (2|two)$|^(apt|apartment|suite|unit)( (apt|apartment|suite|unit|number|no|or|etc))*$/;
const ZIP = /^(zip|postal|post)( ?code)?( (or )?(zip|postal|post)( ?code)?)?$/;

/** One box for the whole address, or a street line next to boxes for the rest */
function address(l: string, form: string[], c: Profile["contact"]): string {
  if (!c.address1) return "";
  const line = /street|line|\d$|one$/.test(l), split = form.some((x) => ZIP.test(x) || LINE2.test(x) || /^(city|town)\b/.test(x));
  const street = form.some((x) => LINE2.test(x)) ? c.address1 : [c.address1, c.address2].filter(Boolean).join(", ");
  return line || split ? street : [street, c.city, `${c.state} ${c.zip}`.trim()].filter(Boolean).join(", ");
}

function fromProfile(field: Field, p: Profile, form: string[]): string | null {
  // Forms often say whose place it is: "Home city", "Mailing address: ZIP"
  const l = norm(field.label).replace(/^((home|mailing|permanent|residential|your) (address )?)(?=(city|town|state|province|zip|postal|country)\b)/, ""), c = p.contact, pref = p.preferences;
  if (field.type === "file" || field.type === "checkbox" || field.type === "multiselect") return null;
  const is = (re: RegExp) => re.test(l);
  let v = "";
  if (is(/^(legal )?first name$/)) v = c.firstName;
  else if (is(/^(legal )?middle name$/)) v = c.middleName;
  else if (is(/^preferred (first )?name$|^nickname$/)) v = c.preferredName || c.firstName;
  else if (is(/^(legal )?last name$|^surname$|^family name$/)) v = c.lastName;
  else if (is(/^(your |legal )?(full )?(legal )?name$/)) v = `${c.firstName} ${c.lastName}`.trim();
  else if (is(/^(your )?e ?mail( address)?$/)) v = c.email;
  else if (is(/^(your )?(mobile |cell )?phone( number)?$/)) v = c.phone;
  else if (is(/^(your )?linked ?in( profile)?( url| link)?$/)) v = c.linkedin;
  else if (is(/^(your )?git ?hub( profile| url| link)*$/)) v = c.github;
  else if (is(/^(your )?((personal )?website|portfolio)( url| link)?$/)) v = c.website;
  else if (is(/^(current )?(location|city)( city)?$|^location city$/)) v = is(/^city$/) || !c.state ? c.city : [c.city, c.state].filter(Boolean).join(", ");
  else if (is(LINE2)) v = c.address2;
  else if (ADDRESS.test(l) && !is(/zip|post/)) v = address(l, form, c);
  else if (is(ZIP)) v = c.zip;
  else if (is(/^town$|^city (or )?town$/)) v = c.city;
  else if (is(/^state( (or )?(province|region|territory))*$/)) v = c.state;
  else if (is(/^country( of residence)?$/)) v = c.country;
  else if (is(/^(earliest |available |preferred |desired |possible )*start date$|^when (can|could) you start$|^date available( to start)?$/)) v = pref.startDate;
  else if (is(/^(what is )?(your )?(current )?notice period$/)) v = pref.noticePeriod;
  else if (is(/^(desired|expected) (annual )?(salary|compensation|pay)$|^(annual )?(salary|compensation) (expectations?|requirements?)$/)) v = pref.salaryExpectation;
  else if (is(/^how did you (first )?(hear|learn|find out) about /)) v = pref.heardAbout;
  else if (is(/^(are you )?(willing|open) to relocat(e|ing)( for this (role|position|job))?$/)) return pref.willingToRelocate === null ? null : yesNo(field, pref.willingToRelocate);
  else if (is(/^are you (at least|over|above) (the age of )?18( years?)?( (of age|old|or older|of age or older|old or older))?$|^are you 18( years?)?( (of age|old))? or (older|over)$/)) return p.workAuthorization.over18 === null ? null : yesNo(field, p.workAuthorization.over18);
  else if (is(/^(current|most recent) (company|employer)$/)) v = p.employment[0]?.company ?? "";
  else if (is(/^(current|most recent) (job )?title$/)) v = p.employment[0]?.title ?? "";
  else return workStatus(field, p);
  return v ? pick(field, v) : null;
}

/** US work authorization, only for clearly worded questions. Anything else goes to Alex. */
function workStatus(field: Field, p: Profile): string | null {
  const l = field.label, { authorizedInUs: ok, needsSponsorship: needs } = p.workAuthorization;
  if (OTHER_COUNTRY.test(l)) return null;
  const sponsor = /sponsor/i.test(l), authorized = /(authori[sz]ed|eligible|legal(ly)? .*right|right) to work/i.test(l);
  if (sponsor && !authorized && /\b(require|need)\b/i.test(l) && !/\b(without|not)\b/i.test(l)) return needs === null ? null : yesNo(field, needs);
  if (authorized && !sponsor && IN_US.test(l) && !/\b(not|without)\b/i.test(l)) return ok === null ? null : yesNo(field, ok);
  if (authorized && sponsor && IN_US.test(l) && /without/i.test(l) && !/\bnot\b/i.test(l)) return ok === null || needs === null ? null : yesNo(field, ok && !needs);
  return null;
}

export interface LibraryAnswer { question_key: string; company: string; value: string }
/** Fits a remembered answer to this form's options. Null if it no longer fits. */
export function fit(field: Field, value: string | string[]): string | string[] | null {
  if (field.type === "file") return null;
  const list = Array.isArray(value) ? value : [value];
  if (field.type === "multiselect") {
    const picked = list.map((v) => pick(field, v));
    return picked.length && picked.every((v) => v !== null) ? (picked as string[]) : null;
  }
  return list.length === 1 && list[0] ? pick(field, list[0]) : null;
}

export interface Resolved { answers: Answers; askClaude: Field[]; askAlex: Field[] }

export function resolve(fields: Field[], known: Answers, profile: Profile, library: LibraryAnswer[], company: string): Resolved {
  const out: Resolved = { answers: {}, askClaude: [], askAlex: [] };
  const form = fields.map((f) => norm(f.label));
  for (const field of fields) {
    const label = norm(field.label);
    const kept = known[field.key];
    if (kept) { out.answers[field.key] = kept; continue; }

    if (field.type === "file") {
      if (/resume|\bcv\b/.test(label)) out.answers[field.key] = { value: "resume", source: "resume", kind: "fact" };
      else if (field.required) out.askAlex.push(field);
      continue;
    }
    const fact = fromProfile(field, profile, form);
    if (fact) { out.answers[field.key] = { value: fact, source: "profile", kind: "fact" }; continue; }

    const saved = library.find((a) => a.question_key === label && a.company === norm(company)) ?? library.find((a) => a.question_key === label && a.company === "");
    const fitted = saved && fit(field, JSON.parse(saved.value) as string | string[]);
    if (fitted) { out.answers[field.key] = { value: fitted, source: "library", kind: "fact" }; continue; }

    if (isSensitive(field.label) || field.type === "checkbox") { if (field.required) out.askAlex.push(field); }
    else if (field.required || field.type === "textarea") out.askClaude.push(field);
    // Other optional questions stay empty
  }
  return out;
}

const Reply = z.object({
  answers: z.array(z.object({
    key: z.string(),
    canAnswer: z.boolean().describe("false if the profile does not contain what is needed"),
    kind: z.enum(["fact", "written"]).describe("written: prose such as a motivation. fact: anything else."),
    values: z.array(z.string()).describe("One value, or several for a multiselect. For a question with options, copy the option exactly."),
    evidence: z.array(z.string()).describe("Words copied exactly from the candidate profile that support the answer"),
  })),
});

export const answerWork: Work<typeof Reply> = {
  instructions: `Answer job application questions for the candidate, in the first person, using only the candidate profile and earlier approved answers.
Never invent or stretch experience, numbers, dates or qualifications. If the profile does not clearly contain the answer, set canAnswer to false. That is a good outcome: the candidate will be asked.
Every answer needs evidence copied word for word from the profile. For prose, write 60 to 150 plain words unless the question says otherwise, make every claim about the candidate traceable to the profile, and follow writingNotes.
Return one entry for each question key.`,
  schema: Reply,
  async apply(env, ref, reply, input) {
    const app = await getApp(env, Number(ref));
    if (!app || app.status !== "thinking") return;
    const [job, profile] = await Promise.all([getJob(env, app.job_id), getProfile(env)]);
    if (!job || !profile) return;
    const fields = parseFields(app), answers = parseAnswers(app), facts = profileText(profile.value);
    const asked = fields.filter((f) => !answers[f.key] && !isSensitive(f.label));
    const questions = new Set((input.questions as { key: string }[] | undefined ?? []).map((q) => q.key));
    const missed = asked.filter((f) => questions.has(f.key) && f.required && f.type !== "file" && f.type !== "checkbox" && !reply.answers.some((a) => a.key === f.key));
    if (missed.length) throw new RejectedAnswer(`Missing an entry for: ${missed.map((f) => f.key).join(", ")}`);
    for (const a of reply.answers) {
      const field = asked.find((f) => f.key === a.key);
      const checked = field && checkAnswer(field, a, facts);
      if (checked) answers[field.key] = checked;
    }
    await finishPreparing(env, app, job, fields, answers);
  },
};

/** The guard against made-up qualifications: no real quote, no answer */
export function checkAnswer(field: Field, a: z.infer<typeof Reply>["answers"][number], facts: string): Answer | null {
  if (!a.canAnswer || !a.values.length || !a.evidence.length || !a.evidence.every((e) => quoted(e, facts))) return null;
  const value = fit(field, field.type === "multiselect" ? a.values : a.values[0]!);
  return value ? { value, source: "ai", kind: a.kind, evidence: a.evidence } : null;
}
