/** Read-only Gmail access. The agent has no permission to send, change or delete mail. */
import { vaultDelete, vaultGet, vaultPut } from "./crypto";
import type { Env } from "./env";
import { decodeEntities, getJson, htmlToText, MINUTE, now } from "./util";

const SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const callback = (origin: string) => `${origin}/private/jobs/api/gmail/callback`;

export async function connectUrl(env: Env, origin: string): Promise<string> {
  if (!env.GOOGLE_CLIENT_ID) throw new Error("GOOGLE_CLIENT_ID is not set");
  const state = crypto.randomUUID() + crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM oauth_states WHERE expires_at < ?").bind(now()),
    env.DB.prepare("INSERT INTO oauth_states (state, expires_at) VALUES (?, ?)").bind(state, now() + 10 * MINUTE),
  ]);
  return "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri: callback(origin), response_type: "code", scope: SCOPE, access_type: "offline", prompt: "consent", state });
}

async function token(env: Env, params: Record<string, string>) {
  const res = await fetch("https://oauth2.googleapis.com/token", { method: "POST", body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID ?? "", client_secret: env.GOOGLE_CLIENT_SECRET ?? "", ...params }) });
  const body = await res.json<{ access_token?: string; refresh_token?: string; error?: string }>();
  if (!res.ok || !body.access_token) throw new GmailError(body.error === "invalid_grant" ? "Gmail access has ended. Connect it again in Settings." : `Google answered: ${body.error ?? res.status}`);
  return body;
}
export class GmailError extends Error {}

export async function finishConnect(env: Env, origin: string, code: string, state: string) {
  const ok = await env.DB.prepare("DELETE FROM oauth_states WHERE state = ? AND expires_at > ? RETURNING state").bind(state, now()).first();
  if (!ok) throw new GmailError("This sign-in link has expired. Start again from Settings.");
  const t = await token(env, { grant_type: "authorization_code", code, redirect_uri: callback(origin) });
  if (!t.refresh_token) throw new GmailError("Google did not return lasting access. Remove the app from your Google account and connect again.");
  await vaultPut(env, "gmail", t.refresh_token);
}

export async function disconnect(env: Env) {
  const refresh = await vaultGet(env, "gmail").catch(() => null);
  if (refresh) await fetch("https://oauth2.googleapis.com/revoke", { method: "POST", body: new URLSearchParams({ token: refresh }) }).catch(() => undefined);
  await vaultDelete(env, "gmail");
}

export interface Mail { id: string; threadId: string; from: string; subject: string; receivedAt: number; text: string }
interface Part { mimeType?: string; body?: { data?: string }; parts?: Part[] }

const decode = (data: string) => new TextDecoder().decode(Uint8Array.from(atob(data.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)));
export function bodyText(p: Part): string {
  const find = (part: Part, type: string): string => (part.mimeType === type && part.body?.data ? decode(part.body.data) : (part.parts ?? []).map((x) => find(x, type)).filter(Boolean).join("\n"));
  const html = find(p, "text/html");
  // Keep links: job alerts are mostly links
  return find(p, "text/plain") || htmlToText(html.replace(/<a\b[^>]*href="(https?:[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, "$2 ($1) "));
}

const ATS = ["greenhouse.io", "greenhouse-mail.io", "lever.co", "ashbyhq.com", "myworkday.com", "myworkdayjobs.com", "smartrecruiters.com", "icims.com", "jobvite.com", "workable.com", "workablemail.com", "recruitee.com", "linkedin.com", "hackerrankforwork.com", "codesignal.com"];
const WORDS = ["application", "applying", "interview", "assessment", "candidacy", "candidate", "recruiter", "position", "opportunity", "\"next steps\"", "\"job offer\"", "\"offer letter\"", "role"];
const PHRASES = ["\"thank you for applying\"", "\"thanks for applying\"", "\"your application\"", "\"your recent application\"", "\"your candidacy\"", "\"you applied\"", "\"application was sent\""];
const REST = "-in:chats -in:sent -in:drafts";
export const QUERY = `{from:(${ATS.join(" OR ")}) subject:(${WORDS.join(" OR ")}) ${PHRASES.join(" ")}} ${REST}`;
/** For the first pass: old job ads are of no use, so mail from job sites counts only if it speaks of an application */
export const IMPORT_QUERY = `{from:(${ATS.filter((d) => d !== "linkedin.com").join(" OR ")}) subject:(${WORDS.filter((w) => !["position", "opportunity", "role"].includes(w)).join(" OR ")}) ${PHRASES.join(" ")}} -from:(jobalerts-noreply@linkedin.com OR alert@indeed.com) -subject:"job alert" ${REST}`;

async function client(env: Env) {
  const refresh = await vaultGet(env, "gmail");
  if (!refresh) throw new GmailError("Gmail is not connected");
  const { access_token } = await token(env, { grant_type: "refresh_token", refresh_token: refresh });
  return <T>(path: string) => getJson<T>(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, { headers: { Authorization: `Bearer ${access_token}` } });
}

/** Links that open an account by themselves. They are for the agent only, and are cut from what Claude reads. */
const ACCOUNT_LINK = /https:\/\/[^\s"'<>()]*(?:\/activate\/|passwordreset|resetpassword|verify)[^\s"'<>()]*/gi;
export const hideLinks = (text: string) => text.replace(ACCOUNT_LINK, "[account link]");

/** The newest Workday verification link for one employer, or null. Only a link to that employer's own site counts. */
export async function verifyLink(env: Env, host: string, since: number): Promise<string | null> {
  const api = await client(env);
  const { messages = [] } = await api<{ messages?: { id: string }[] }>("messages?" + new URLSearchParams({ q: `from:(myworkday.com OR myworkdayjobs.com OR workday.com) after:${Math.floor(since / 1000)}`, maxResults: "10" }));
  for (const { id } of messages) {
    const m = await api<{ payload: Part }>(`messages/${id}?format=full`), all: string[] = [];
    const collect = (p: Part) => { if (p.body?.data && /^text\//.test(p.mimeType ?? "")) all.push(decodeEntities(decode(p.body.data))); p.parts?.forEach(collect); };
    collect(m.payload);
    for (const link of all.join("\n").match(/https:\/\/[^\s"'<>()]+/g) ?? []) {
      const u = URL.canParse(link) ? new URL(link) : null;
      if (u && u.hostname.toLowerCase() === `${host}.myworkdayjobs.com` && /\/activate\//i.test(u.pathname)) return u.href;
    }
  }
  return null;
}

/** Mail since a time, oldest first, and how many more there are */
export async function newMail(env: Env, query: string, since: number, isKnown: (ids: string[]) => Promise<Set<string>>, limit = 40): Promise<{ mail: Mail[]; left: number }> {
  const api = await client(env);
  const ids: string[] = [];
  let pageToken = "";
  do {
    const page = await api<{ messages?: { id: string }[]; nextPageToken?: string }>("messages?" + new URLSearchParams({ q: `${query} after:${Math.floor(since / 1000)}`, maxResults: "100", ...(pageToken ? { pageToken } : {}) }));
    ids.push(...(page.messages ?? []).map((m) => m.id));
    pageToken = page.nextPageToken ?? "";
  } while (pageToken && ids.length < 3000);
  const known = await isKnown(ids), fresh = ids.filter((x) => !known.has(x)).reverse();
  const out: Mail[] = [];
  // Oldest first, so a confirmation is read before the rejection that follows it
  for (const id of fresh.slice(0, limit)) {
    const m = await api<{ id: string; threadId: string; internalDate: string; payload: Part & { headers: { name: string; value: string }[] } }>(`messages/${id}?format=full`);
    const header = (n: string) => m.payload.headers.find((h) => h.name.toLowerCase() === n)?.value ?? "";
    out.push({ id: m.id, threadId: m.threadId, from: header("from"), subject: header("subject"), receivedAt: Number(m.internalDate), text: hideLinks(bodyText(m.payload)).slice(0, 12_000) });
  }
  return { mail: out, left: fresh.length - out.length };
}
