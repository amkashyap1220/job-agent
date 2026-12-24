/** The people named in an employer's email, and their LinkedIn profiles. LinkedIn itself is never opened. */
import { z } from "zod";
import type { Env } from "./env";
import { think } from "./queue";
import { norm, quoted } from "./util";

export const People = z.array(z.object({
  name: z.string(),
  title: z.string().describe("Their job title, copied from the email, or empty"),
  email: z.string().describe("Their own address, copied from the email, or empty. Not an automatic address."),
  phone: z.string().describe("Copied from the email, or empty"),
  linkedin: z.string().describe("Their LinkedIn address if the email contains it, or empty"),
})).max(10).default([]).describe("People at the employer or recruiter, such as in the sender line or a signature. Not the candidate, and not a company or team name.");

const PROFILE = /^https:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/in\/([\w%.-]+)\/?(?:[?#].*)?$/i;
export const profileUrl = (url: string) => { const m = url.trim().replace(/^http:/, "https:").match(PROFILE); return m ? `https://www.linkedin.com/in/${m[1]}` : ""; };

export async function savePeople(env: Env, appId: number, people: z.infer<typeof People>, source: string) {
  const job = await env.DB.prepare("SELECT j.company FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.id = ?").bind(appId).first<{ company: string }>();
  for (const p of people) {
    // Only what the email really says
    if (norm(p.name).split(" ").length < 2 || !quoted(p.name, source)) continue;
    const has = (s: string) => (s && source.toLowerCase().includes(s.trim().toLowerCase()) ? s.trim() : "");
    const linkedin = has(p.linkedin) && profileUrl(p.linkedin);
    const row = await env.DB.prepare(`INSERT INTO contacts (application_id, name, name_key, title, email, phone, linkedin, linkedin_sure) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
      ON CONFLICT (application_id, name_key) DO UPDATE SET title = CASE WHEN ?4 != '' THEN ?4 ELSE title END, email = CASE WHEN ?5 != '' THEN ?5 ELSE email END, phone = CASE WHEN ?6 != '' THEN ?6 ELSE phone END,
        linkedin = CASE WHEN ?7 != '' THEN ?7 ELSE linkedin END, linkedin_sure = MAX(linkedin_sure, ?8) RETURNING id, linkedin`)
      .bind(appId, p.name.trim(), norm(p.name), quoted(p.title, source) ? p.title.trim() : "", has(p.email), has(p.phone), linkedin, Number(Boolean(linkedin))).first<{ id: number; linkedin: string }>();
    if (!row!.linkedin && !await env.DB.prepare("SELECT 1 FROM thinking WHERE kind = 'boards' AND ref = ?").bind(`person:${row!.id}`).first())
      await think(env, "boards", `person:${row!.id}`, { person: { name: p.name.trim(), title: p.title.trim(), company: job!.company } });
  }
}

/** A profile from a web search. The name has to fit, and it is always shown as a possible match. */
export async function settlePerson(env: Env, id: number, urls: string[]) {
  const c = await env.DB.prepare("SELECT name_key, linkedin FROM contacts WHERE id = ?").bind(id).first<{ name_key: string; linkedin: string }>();
  if (!c || c.linkedin) return;
  const names = c.name_key.split(" "), need = [names[0]!, names.at(-1)!];
  const hit = urls.map(profileUrl).find((u) => u && need.every((n) => norm(decodeURIComponent(u.split("/in/")[1]!)).replace(/ /g, "").includes(n)));
  if (hit) await env.DB.prepare("UPDATE contacts SET linkedin = ?, linkedin_sure = 0 WHERE id = ?").bind(hit, id).run();
}
