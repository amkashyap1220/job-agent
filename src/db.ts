import type { Env } from "./env";
import { completeProfile, Profile, Settings, type Answers, type Field } from "./schema";
import { now } from "./util";

export interface JobRow {
  id: number; source_id: number | null; kind: string; external_id: string; company: string; title: string; location: string;
  remote: number | null; salary_min: number | null; salary_max: number | null; url: string; description: string | null;
  fingerprint: string; status: string; reason: string | null; score: number | null; assessment: string | null; priority: number;
  found_at: number; scored_at: number | null;
}
export interface AppRow {
  id: number; job_id: number; resume_id: number | null; status: string; last_step: string | null; fields: string; answers: string;
  live: number; approved_at: number | null; submit_intent_at: number | null; submitted_at: number | null; by_hand: number; screenshot_key: string | null;
  attempts: number; next_attempt_at: number; error: string | null; created_at: number; updated_at: number;
}
export interface ResumeRow { id: number; label: string; file_name: string; r2_key: string; size: number; is_default: number }

export async function getSettings(env: Env): Promise<Settings> {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE id = 1").first<{ value: string }>();
  return Settings.parse(row ? JSON.parse(row.value) : {});
}
export async function saveSettings(env: Env, value: Settings) {
  await env.DB.prepare("INSERT INTO settings (id, value, updated_at) VALUES (1, ?1, ?2) ON CONFLICT (id) DO UPDATE SET value = ?1, updated_at = ?2")
    .bind(JSON.stringify(value), now()).run();
}

export async function getProfile(env: Env): Promise<{ value: Profile; confirmed: boolean } | null> {
  const row = await env.DB.prepare("SELECT value, confirmed_at FROM profile WHERE id = 1").first<{ value: string; confirmed_at: number | null }>();
  return row ? { value: Profile.parse(completeProfile(JSON.parse(row.value))), confirmed: row.confirmed_at !== null } : null;
}
export async function saveProfile(env: Env, value: Profile, confirmed: boolean) {
  await env.DB.prepare("INSERT INTO profile (id, value, confirmed_at, updated_at) VALUES (1, ?1, ?2, ?3) ON CONFLICT (id) DO UPDATE SET value = ?1, confirmed_at = ?2, updated_at = ?3")
    .bind(JSON.stringify(value), confirmed ? now() : null, now()).run();
}

export async function log(env: Env, event: string, detail = "", opts: { actor?: string; applicationId?: number; level?: "info" | "warn" | "error" } = {}) {
  await env.DB.prepare("INSERT INTO activity (at, actor, event, detail, application_id, level) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(now(), opts.actor ?? "agent", event, detail.slice(0, 1000), opts.applicationId ?? null, opts.level ?? "info").run();
}

export interface NewAction { kind: string; title: string; detail?: string; applicationId?: number; emailId?: string; payload?: unknown; dedupe: string }
/** Opens an action item, unless the same one is already open */
export async function addAction(env: Env, a: NewAction) {
  await env.DB.prepare(`INSERT INTO action_items (kind, title, detail, application_id, email_id, payload, dedupe, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
    .bind(a.kind, a.title, a.detail ?? null, a.applicationId ?? null, a.emailId ?? null, JSON.stringify(a.payload ?? {}), a.dedupe, now()).run();
}
/** Closes the agent's own items about an application. Items about an email stay until Alex closes them. */
export async function closeActions(env: Env, applicationId: number, kinds?: string[]) {
  const filter = kinds ? `AND kind IN (${kinds.map(() => "?").join(",")})` : "AND email_id IS NULL";
  await env.DB.prepare(`UPDATE action_items SET status = 'done', resolved_at = ? WHERE application_id = ? AND status = 'open' ${filter}`)
    .bind(now(), applicationId, ...(kinds ?? [])).run();
}

const COLUMNS = ["resume_id", "last_step", "fields", "answers", "live", "approved_at", "submitted_at", "screenshot_key", "attempts", "next_attempt_at", "error", "by_hand"] as const;
type Changes = Partial<Record<(typeof COLUMNS)[number], string | number | null>>;

export async function updateApp(env: Env, id: number, changes: Changes) {
  const cols = COLUMNS.filter((c) => c in changes);
  await env.DB.prepare(`UPDATE applications SET ${[...cols, "updated_at"].map((c) => `${c} = ?`).join(", ")} WHERE id = ?`)
    .bind(...cols.map((c) => changes[c] ?? null), now(), id).run();
}

/** Moves an application to a new status only if it still has the status we think it has */
export async function moveApp(env: Env, id: number, from: string | string[], to: string, note = "", changes: Changes = {}, actor = "agent", at = now()): Promise<boolean> {
  const froms = Array.isArray(from) ? from : [from];
  const before = await env.DB.prepare("SELECT status FROM applications WHERE id = ?").bind(id).first<{ status: string }>();
  if (!before || !froms.includes(before.status)) return false;
  const cols = COLUMNS.filter((c) => c in changes);
  const res = await env.DB.prepare(`UPDATE applications SET ${["status", "updated_at", ...cols].map((c) => `${c} = ?`).join(", ")} WHERE id = ? AND status = ?`)
    .bind(to, now(), ...cols.map((c) => changes[c] ?? null), id, before.status).run();
  if (!res.meta.changes) return false;
  await env.DB.prepare("INSERT INTO application_events (application_id, from_status, to_status, note, at) VALUES (?, ?, ?, ?, ?)")
    .bind(id, before.status, to, note || null, at).run();
  await log(env, `application ${to.replace(/_/g, " ")}`, note, { applicationId: id, actor, level: to === "failed" ? "error" : "info" });
  return true;
}

export const getApp = (env: Env, id: number) => env.DB.prepare("SELECT * FROM applications WHERE id = ?").bind(id).first<AppRow>();
export const getJob = (env: Env, id: number) => env.DB.prepare("SELECT * FROM jobs WHERE id = ?").bind(id).first<JobRow>();
export const parseFields = (a: AppRow) => JSON.parse(a.fields) as Field[];
export const parseAnswers = (a: AppRow) => JSON.parse(a.answers) as Answers;
export const defaultResume = (env: Env) => env.DB.prepare("SELECT * FROM resumes WHERE deleted_at IS NULL ORDER BY is_default DESC, id DESC LIMIT 1").first<ResumeRow>();
