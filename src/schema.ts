/** Shapes shared by the Worker and the dashboard. */
import { z } from "zod";

export const MODELS = {
  "claude-opus-5-6": { name: "Opus 5.6", input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-6": { name: "Sonnet 5.6", input: 2, output: 10, cacheRead: 0.1 },
  "claude-haiku-5-5": { name: "Haiku 5.5", input: 0.1, output: 0.5, cacheRead: 0.01 },
} as const;
export type Model = keyof typeof MODELS;
const model = z.enum(Object.keys(MODELS) as [Model, ...Model[]]);

const words = z.array(z.string().trim().min(1).max(120)).max(100);

export const Settings = z.object({
  agentEnabled: z.boolean().default(false),
  searchEveryHours: z.number().min(1).max(168).default(4),
  maxApplicationsPerDay: z.number().int().min(0).max(50).default(15),
  maxScoredPerDay: z.number().int().min(0).max(500).default(40),
  minScore: z.number().int().min(0).max(100).default(70),
  titles: words.default([]),
  locations: words.default([]),
  remote: z.enum(["any", "remote_or_listed", "remote_only"]).default("remote_or_listed"),
  salaryMin: z.number().int().min(0).nullable().default(null),
  excludeCompanies: words.default([]),
  excludeKeywords: words.default([]),
  findBoards: z.boolean().default(true),
  /** Prepare applications for qualified jobs without waiting for a yes on each job */
  autoPrepare: z.boolean().default(false),
  /** always: every application waits for approval. known_answers: only those with an answer not approved before. */
  approval: z.enum(["always", "known_answers"]).default("always"),
  /** test: fill in the form, take a picture and stop. live: press submit. */
  submitMode: z.enum(["test", "live"]).default("test"),
  /** scheduled: a scheduled Claude task on the Claude subscription does the thinking. api: the paid Claude API does. */
  thinking: z.enum(["scheduled", "api"]).default("scheduled"),
  apiModel: model.default("claude-opus-5-6"),
  monthlyApiBudgetUsd: z.number().min(0).max(1000).default(30),
  writingNotes: z.string().max(2000).default(""),
  emailEnabled: z.boolean().default(true),
  emailEveryMinutes: z.number().int().min(5).max(1440).default(15),
  notify: z.boolean().default(false),
  timezone: z.string().max(60).refine((tz) => { try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; } }, "Unknown time zone").default("America/Chicago"),
});
export type Settings = z.infer<typeof Settings>;

const text = z.string().describe("Empty string if the resume does not say");
export const Profile = z.object({
  contact: z.object({
    firstName: text, middleName: text, lastName: text, preferredName: text, email: text, phone: text,
    address1: text.describe("Street address. Empty string if the resume does not say"), address2: text.describe("Apartment, suite or unit. Empty string if the resume does not say"),
    city: text, state: text, zip: text, country: text,
    linkedin: text, github: text, website: text,
  }),
  summary: text,
  employment: z.array(z.object({
    company: z.string(), title: z.string(), location: text, start: text, end: z.string().describe("'Present' if current"),
    highlights: z.array(z.string()).describe("Copied word for word from the resume"),
  })),
  education: z.array(z.object({ school: z.string(), degree: text, field: text, start: text, end: text, details: text })),
  skills: z.array(z.string()),
  projects: z.array(z.object({ name: z.string(), description: text, link: text })),
  certifications: z.array(z.string()),
  workAuthorization: z.object({
    authorizedInUs: z.boolean().nullable().describe("null unless the resume states it"),
    needsSponsorship: z.boolean().nullable().describe("null unless the resume states it"),
    over18: z.boolean().nullable().describe("null unless the resume states it"),
  }),
  preferences: z.object({ salaryExpectation: text, startDate: text, noticePeriod: text, heardAbout: z.string().describe("Always an empty string: not on a resume"), willingToRelocate: z.boolean().nullable().describe("null unless the resume states it") }),
});
export type Profile = z.infer<typeof Profile>;

const BLANK: Pick<Profile, "contact" | "workAuthorization" | "preferences"> = {
  contact: { firstName: "", middleName: "", lastName: "", preferredName: "", email: "", phone: "", address1: "", address2: "", city: "", state: "", zip: "", country: "", linkedin: "", github: "", website: "" },
  workAuthorization: { authorizedInUs: null, needsSponsorship: null, over18: null },
  preferences: { salaryExpectation: "", startDate: "", noticePeriod: "", heardAbout: "", willingToRelocate: null },
};
/** A profile saved before a detail was added lacks it: take it from the old profile, or leave it blank */
export function completeProfile(raw: unknown, old?: Profile): unknown {
  if (!raw || typeof raw !== "object") return raw;
  const p = raw as Partial<Profile>;
  return {
    ...p,
    contact: { ...BLANK.contact, ...old?.contact, ...p.contact },
    workAuthorization: { ...BLANK.workAuthorization, ...old?.workAuthorization, ...p.workAuthorization },
    preferences: { ...BLANK.preferences, ...old?.preferences, ...p.preferences },
  };
}

export type FieldType = "text" | "textarea" | "select" | "multiselect" | "checkbox" | "file";
export interface Field {
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  options: string[];
}
export interface Answer {
  value: string | string[];
  source: "profile" | "library" | "ai" | "user" | "resume";
  /** fact: a statement about the candidate. written: prose drafted for this application. */
  kind: "fact" | "written";
  evidence?: string[];
}
export type Answers = Record<string, Answer>;

export interface Requirement { requirement: string; importance: "must" | "nice"; met: "yes" | "partial" | "no"; evidence: string }
export interface Assessment { summary: string; requirements: Requirement[]; concerns: string[]; preferenceConflicts: string[] }

/** Employers have the application, or it has reached an outcome */
export const SENT = ["submitted", "assessment", "interview", "offer", "rejected"] as const;
export const WAITING = ["submitted", "assessment", "interview"] as const;
