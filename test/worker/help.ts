import { env as raw } from "cloudflare:workers";
import { vi } from "vitest";
import { handleApi } from "../../src/api";
import { getApp, saveProfile, saveSettings } from "../../src/db";
import type { Env } from "../../src/env";
import { Profile, Settings } from "../../src/schema";
import { claim, finish } from "../../src/thinking";

export const env = raw as unknown as Env;
export const profile = (): Profile => ({
  contact: { firstName: "Sam", middleName: "", lastName: "Rivera", preferredName: "", email: "sam@example.com", phone: "312-555-0100", address1: "100 Example St", address2: "Apt 4", city: "Chicago", state: "IL", zip: "60601", country: "United States", linkedin: "https://www.linkedin.com/in/example", github: "https://github.com/example", website: "" },
  summary: "Developer",
  employment: [{ company: "Acme", title: "Developer", location: "Chicago", start: "2022", end: "Present", highlights: ["Built billing services in C# and SQL Server", "Led a move from SVN to Git"] }],
  education: [], skills: ["C#", "TypeScript", "SQL"], projects: [], certifications: [],
  workAuthorization: { authorizedInUs: true, needsSponsorship: false, over18: null },
  preferences: { salaryExpectation: "", startDate: "", noticePeriod: "", heardAbout: "", willingToRelocate: null },
});
export async function ready(settings: Partial<Settings> = {}) {
  await saveSettings(env, Settings.parse({ agentEnabled: true, titles: ["developer"], locations: ["Chicago"], ...settings }));
  await saveProfile(env, profile(), true);
  // Tests that search these sites add them back
  await env.DB.prepare("DELETE FROM sources").run();
  await env.FILES.put("r.pdf", "%PDF-1.4 test");
  await env.DB.prepare("INSERT INTO resumes (label, file_name, r2_key, size, is_default, created_at) VALUES ('Main', 'resume.pdf', 'r.pdf', 9, 1, 1)").run();
}
let n = 0;
export async function job(over: Record<string, unknown> = {}): Promise<number> {
  const j = { kind: "greenhouse", external_id: `beta/${++n}`, company: "Beta", title: `Developer ${n}`, location: "Chicago", url: "https://job-boards.greenhouse.io/beta/jobs/1", description: "We need C#.", fingerprint: `beta|developer ${n}`, status: "recommended", score: 80, found_at: 1, ...over };
  const keys = Object.keys(j);
  return (await env.DB.prepare(`INSERT INTO jobs (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")}) RETURNING id`).bind(...Object.values(j)).first<{ id: number }>())!.id;
}
export const call = async (path: string, method = "GET", body?: unknown) => {
  const res = await handleApi(new Request(`https://alexanderk.dev/private/jobs/api${path}`, { method, ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }) }), env, "Alex");
  return { status: res.status, body: await res.json<any>() };
};
/** Plays the scheduled Claude task: takes the next piece of work and answers it */
export async function answerNext(answer: unknown) {
  const [row] = await claim(env, 1);
  if (!row) throw new Error("No work is waiting");
  return { row, problem: await finish(env, row.id, answer) };
}
export const web = (pages: Record<string, unknown>) => vi.stubGlobal("fetch", vi.fn(async (input: any) => {
  const url = String(input.url ?? input), hit = Object.keys(pages).find((k) => url.includes(k));
  if (!hit) throw new Error(`Unexpected request to ${url}`);
  const page = pages[hit];
  return page instanceof Response ? page.clone() : Response.json(page);
}));
export const status = async (id: number) => (await getApp(env, id))!.status;
export const actions = async (kind?: string) => (await env.DB.prepare("SELECT * FROM action_items WHERE status = 'open'").all<any>()).results.filter((a) => !kind || a.kind === kind);
