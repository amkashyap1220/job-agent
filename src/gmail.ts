/** Google sign-in, and read-only Gmail access. The agent has no permission to send, change or delete mail. */
import { vaultDelete, vaultGet, vaultPut } from "./crypto";
import type { Env } from "./env";
import { htmlToText, MINUTE, now } from "./util";

const GMAIL = "https://www.googleapis.com/auth/gmail.readonly";
/** Events on calendars Alex owns, and nothing else about the calendar */
const CALENDAR = "https://www.googleapis.com/auth/calendar.events.owned";
const callback = (origin: string) => `${origin}/private/jobs/api/gmail/callback`;

export async function connectUrl(env: Env, origin: string): Promise<string> {
  if (!env.GOOGLE_CLIENT_ID) throw new Error("GOOGLE_CLIENT_ID is not set");
  const state = crypto.randomUUID() + crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM oauth_states WHERE expires_at < ?").bind(now()),
    env.DB.prepare("INSERT INTO oauth_states (state, expires_at) VALUES (?, ?)").bind(state, now() + 10 * MINUTE),
  ]);
  return "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri: callback(origin), response_type: "code", scope: `${GMAIL} ${CALENDAR}`, access_type: "offline", prompt: "consent", state });
}

async function token(env: Env, params: Record<string, string>) {
  const res = await fetch("https://oauth2.googleapis.com/token", { method: "POST", body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID ?? "", client_secret: env.GOOGLE_CLIENT_SECRET ?? "", ...params }) });
  const body = await res.json<{ access_token?: string; refresh_token?: string; scope?: string; error?: string }>();
  if (!res.ok || !body.access_token) throw new GmailError(body.error === "invalid_grant" ? "Gmail access has ended. Connect it again in Settings." : `Google answered: ${body.error ?? res.status}`);
  return body;
}
export class GmailError extends Error {}

export async function finishConnect(env: Env, origin: string, code: string, state: string) {
  const ok = await env.DB.prepare("DELETE FROM oauth_states WHERE state = ? AND expires_at > ? RETURNING state").bind(state, now()).first();
  if (!ok) throw new GmailError("This sign-in link has expired. Start again from Settings.");
  const t = await token(env, { grant_type: "authorization_code", code, redirect_uri: callback(origin) });
  if (!t.refresh_token) throw new GmailError("Google did not return lasting access. Remove the app from your Google account and connect again.");
  const granted = (t.scope ?? "").split(" ");
  if (!granted.includes(GMAIL)) throw new GmailError("Tick the box for Gmail on Google's page, then connect again.");
  await vaultPut(env, "gmail", t.refresh_token);
  const calendar = Number(granted.includes(CALENDAR));
  await env.DB.batch([
    env.DB.prepare("INSERT INTO calendar_sync (id, granted) VALUES (1, ?1) ON CONFLICT (id) DO UPDATE SET granted = ?1, last_error = NULL").bind(calendar),
    env.DB.prepare("UPDATE tasks SET next_at = 0 WHERE name = 'calendar'"),
  ]);
}

export async function disconnect(env: Env) {
  const refresh = await vaultGet(env, "gmail").catch(() => null);
  if (refresh) await fetch("https://oauth2.googleapis.com/revoke", { method: "POST", body: new URLSearchParams({ token: refresh }) }).catch(() => undefined);
  await vaultDelete(env, "gmail");
  await env.DB.prepare("UPDATE calendar_sync SET granted = 0").run();
}

export interface Mail { id: string; threadId: string; out: boolean; from: string; to: string; subject: string; receivedAt: number; text: string; invite: string | null }
interface Part { mimeType?: string; filename?: string; body?: { data?: string; attachmentId?: string }; parts?: Part[] }

const decode = (data: string) => new TextDecoder().decode(Uint8Array.from(atob(data.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)));
export function bodyText(p: Part): string {
  const find = (part: Part, type: string): string => (part.mimeType === type && part.body?.data ? decode(part.body.data) : (part.parts ?? []).map((x) => find(x, type)).filter(Boolean).join("\n"));
  const html = find(p, "text/html");
  // Keep links: job alerts are mostly links
  return find(p, "text/plain") || htmlToText(html.replace(/<a\b[^>]*href="(https?:[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, "$2 ($1) "));
}

const ATS = ["greenhouse.io", "greenhouse-mail.io", "lever.co", "ashbyhq.com", "myworkday.com", "myworkdayjobs.com", "smartrecruiters.com", "icims.com", "jobvite.com", "workable.com", "workablemail.com", "recruitee.com", "newtonsoftware.com", "hackerrankforwork.com", "codesignal.com"];
/** Sites whose job alerts are read for jobs to recommend */
const JOB_SITES = ["linkedin.com", "indeed.com", "ziprecruiter.com", "glassdoor.com", "dice.com", "monster.com", "careerbuilder.com", "builtin.com", "wellfound.com"];
const WORDS = ["application", "applying", "interview", "assessment", "candidacy", "candidate", "recruiter", "recruiting", "position", "opportunity", "\"next steps\"", "\"job offer\"", "\"offer letter\"", "role"];
const PHRASES = ["\"thank you for applying\"", "\"thanks for applying\"", "\"your application\"", "\"your recent application\"", "\"your candidacy\"", "\"you applied\"", "\"application was sent\""];
const REST = "-in:chats -in:drafts";
/** Sent mail is also searched in its text, because people write about jobs under any subject. Mail about something else is dropped after reading. */
export const SENT_QUERY = `in:sent {resume interview recruiter "job application" filename:resume}`;
/** Mail to and from the people known at an employer, who may start a new conversation at any time */
export const peopleQuery = (addresses: string[]) => `{${addresses.map((a) => `from:${a} to:${a}`).join(" ")}} ${REST}`;
export const QUERY = `{from:(${[...ATS, ...JOB_SITES].join(" OR ")}) subject:(${WORDS.join(" OR ")}) ${PHRASES.join(" ")}} ${REST}`;
/** For the first pass: old job ads are of no use, so mail from job sites counts only if it speaks of an application */
export const IMPORT_QUERY = `{from:(${ATS.join(" OR ")}) subject:(${WORDS.filter((w) => !["position", "opportunity", "role"].includes(w)).join(" OR ")}) ${PHRASES.join(" ")}} -from:(jobalerts-noreply@linkedin.com OR alert@indeed.com) -subject:"job alert" ${REST}`;

/** Calls Google with Alex's access. The address is the part after www.googleapis.com or gmail.googleapis.com. */
export async function google(env: Env) {
  const refresh = await vaultGet(env, "gmail");
  if (!refresh) throw new GmailError("Gmail is not connected");
  const { access_token } = await token(env, { grant_type: "refresh_token", refresh_token: refresh });
  return (url: string, init: RequestInit = {}) => fetch(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${access_token}` }, signal: AbortSignal.timeout(30_000) });
}
async function client(env: Env) {
  const call = await google(env);
  return async <T>(path: string) => {
    const res = await call(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`);
    if (!res.ok) { await res.body?.cancel(); throw new Error(`Gmail answered ${res.status}`); }
    return res.json<T>();
  };
}
type Api = Awaited<ReturnType<typeof client>>;

/** Links that open an account by themselves are cut from what is stored and what Claude reads */
const ACCOUNT_LINK = /https?:\/\/[^\s"'<>()]*(?:\/activate\/|passwordreset|resetpassword|verify)[^\s"'<>()]*/gi;
export const hideLinks = (text: string) => text.replace(ACCOUNT_LINK, "[account link]");

/** An invitation's own lines, such as DTSTART and LOCATION. Long lines are folded in the file, so they are joined first. */
export function inviteText(ics: string): { uid: string | null; text: string } {
  const lines = ics.replace(/\r?\n[ \t]/g, "").split(/\r?\n/), from = lines.indexOf("BEGIN:VEVENT"), to = lines.indexOf("END:VEVENT");
  const own = from < 0 ? [] : lines.slice(from + 1, to < 0 ? undefined : to);
  const keep = [...lines.filter((l) => /^METHOD\b/.test(l)), ...own.filter((l) => /^(DTSTART|DTEND|DURATION|SUMMARY|LOCATION|STATUS|ORGANIZER)\b/.test(l))];
  return { uid: own.find((l) => l.startsWith("UID:"))?.slice(4).trim() || null, text: keep.length ? `Attached calendar invitation:\n${keep.join("\n").replace(/\\([,;])/g, "$1").slice(0, 1500)}` : "" };
}
async function invite(api: Api, id: string, p: Part): Promise<{ uid: string | null; text: string }> {
  if (p.mimeType === "text/calendar" || p.mimeType === "application/ics" || /\.ics$/i.test(p.filename ?? "")) {
    const data = p.body?.data ?? (p.body?.attachmentId ? (await api<{ data?: string }>(`messages/${id}/attachments/${p.body.attachmentId}`)).data : "");
    if (data) return inviteText(decode(data));
  }
  for (const part of p.parts ?? []) { const found = await invite(api, id, part); if (found.text) return found; }
  return { uid: null, text: "" };
}

export async function readMessage(api: Api, id: string): Promise<Mail> {
  const m = await api<{ id: string; threadId: string; internalDate: string; labelIds?: string[]; payload: Part & { headers: { name: string; value: string }[] } }>(`messages/${id}?format=full`);
  const header = (n: string) => m.payload.headers.find((h) => h.name.toLowerCase() === n)?.value ?? "";
  const ics = await invite(api, id, m.payload);
  return { id: m.id, threadId: m.threadId, out: Boolean(m.labelIds?.includes("SENT")), from: header("from"), to: [header("to"), header("cc")].filter(Boolean).join(", "), subject: header("subject"), receivedAt: Number(m.internalDate), text: [ics.text, hideLinks(bodyText(m.payload)).slice(0, 12_000)].filter(Boolean).join("\n\n"), invite: ics.uid };
}
export async function readMessages(env: Env, ids: string[]): Promise<Mail[]> {
  const api = await client(env), out: Mail[] = [];
  for (const id of ids) { const m = await readMessage(api, id).catch(() => null); if (m) out.push(m); }   // it may be deleted by now
  return out;
}

/** Mail since a time, oldest first, and how many more there are: what the queries find, and anything else in a conversation already known */
export async function newMail(env: Env, queries: string[], since: number, threads: Set<string>, isKnown: (ids: string[]) => Promise<Set<string>>, limit = 40): Promise<{ mail: Mail[]; left: number }> {
  const api = await client(env);
  const list = async (q: string) => {
    const found: { id: string; threadId: string }[] = [];
    let pageToken = "";
    do {
      const page = await api<{ messages?: { id: string; threadId: string }[]; nextPageToken?: string }>("messages?" + new URLSearchParams({ q: `${q} after:${Math.floor(since / 1000)}`, maxResults: "100", ...(pageToken ? { pageToken } : {}) }));
      found.push(...(page.messages ?? []));
      pageToken = page.nextPageToken ?? "";
    } while (pageToken && found.length < 3000);
    return found;
  };
  const hits = (await Promise.all(queries.map(list))).flat(), known0 = new Set([...threads, ...hits.map((m) => m.threadId)]);
  const rest = (await list(REST)).filter((m) => known0.has(m.threadId)), ids = [...new Set([...hits, ...rest].map((m) => m.id))];
  // Gmail's IDs grow with time, and Gmail lists the newest first
  const known = await isKnown(ids), order = new Map(ids.map((id, i) => [id, i]));
  const fresh = ids.filter((x) => !known.has(x)).sort((a, b) => (/^[0-9a-f]{16}$/.test(a) && /^[0-9a-f]{16}$/.test(b) ? (a < b ? -1 : 1) : order.get(b)! - order.get(a)!));
  const out: Mail[] = [];
  // Oldest first, so a confirmation is read before the rejection that follows it
  for (const id of fresh.slice(0, limit)) out.push(await readMessage(api, id));
  return { mail: out, left: fresh.length - out.length };
}
