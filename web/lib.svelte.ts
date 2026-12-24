/** Talking to the Worker, moving between pages, and showing dates and statuses */
export class ApiError extends Error {}

export async function api<T = unknown>(path: string, method = "GET", data?: unknown): Promise<T> {
  const form = data instanceof FormData;
  const res = await fetch(`/private/jobs/api${path}`, {
    method,
    headers: { "X-Job-Agent": "1", ...(data !== undefined && !form ? { "Content-Type": "application/json" } : {}) },
    body: data === undefined ? undefined : form ? data : JSON.stringify(data),
  }).catch(() => { throw new ApiError("No connection. Check your internet and try again."); });
  // Locked again: loading the page asks for the PIN
  if (res.status === 401) { location.reload(); throw new ApiError("Locked. Enter your PIN again."); }
  const out = await res.json().catch(() => ({ error: "The server sent something unreadable" }));
  if (!res.ok) throw new ApiError(out.error ?? "Something went wrong");
  return out as T;
}

const read = () => { const [path, query] = location.hash.replace(/^#\/?/, "").split("?"); const [page, id] = (path || "overview").split("/"); return { page: page!, id: id ?? "", query: new URLSearchParams(query) }; };
export const route = $state({ now: read() });
addEventListener("hashchange", () => { route.now = read(); scrollTo(0, 0); });

export const toast = $state({ text: "", bad: false });
let timer: ReturnType<typeof setTimeout>;
export function say(text: string, bad = false) { toast.text = text; toast.bad = bad; clearTimeout(timer); timer = setTimeout(() => (toast.text = ""), bad ? 8000 : 4000); }

/** Runs a change, then reloads what is on screen. Says so if it fails. */
export async function act(work: () => Promise<unknown>, done = "", reload?: () => Promise<unknown>): Promise<boolean> {
  try { await work(); if (done) say(done); await reload?.(); return true; } catch (e) { say((e as Error).message, true); return false; }
}

export const open = $state({ actions: 0 });

const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const dayTime = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
export const date = (t: number | null) => (t ? day.format(t) : "–");
export const time = (t: number | null) => (t ? dayTime.format(t) : "–");
const long = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
export const longTime = (t: number) => long.format(t);
export const gmail = (thread: string) => `https://mail.google.com/mail/u/0/#all/${thread}`;
export const person = (address: string) => address.replace(/<[^>]*>/g, "").replace(/"/g, "").trim() || address;
export function ago(t: number | null) {
  if (!t) return "never";
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : date(t);
}
export function until(t: number) {
  const m = Math.round((t - Date.now()) / 60000);
  return m <= 1 ? "within a minute or two" : m < 60 ? `in ${m} min` : m < 1440 ? `in ${Math.round(m / 60)} h` : time(t);
}

export const STATUS: Record<string, { name: string; tone: "plain" | "busy" | "you" | "good" | "bad" }> = {
  unverified: { name: "Sent? Check", tone: "you" }, submitted: { name: "Applied", tone: "plain" }, assessment: { name: "Assessment", tone: "good" }, interview: { name: "Interview", tone: "good" }, offer: { name: "Offer", tone: "good" },
  rejected: { name: "Rejected", tone: "bad" }, stale: { name: "No answer", tone: "plain" }, withdrawn: { name: "Withdrawn", tone: "plain" },
};
export const pay = (lo: number | null, hi: number | null) => (lo || hi ? [lo, hi].filter(Boolean).map((n) => `$${Math.round(n! / 1000)}k`).join(" to ") : "");
export const KIND: Record<string, string> = { greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", smartrecruiters: "SmartRecruiters", recruitee: "Recruitee", workday: "Workday", dice: "Dice", remotive: "Remotive", manual: "Added by you", alert: "Job alert", email: "Found in your email" };
/** Only ever link to web pages: these addresses come from job sites and email */
export const safe = (url: string) => (/^https?:\/\//i.test(url) ? url : undefined);

export interface Mail { id: string; thread_id: string; direction: "in" | "out"; sender: string; recipient: string; subject: string; received_at: number; kind: string; summary: string | null; suggested_reply: string | null; application_id: number | null; company?: string | null; title?: string | null; body?: string | null; unanswered?: number }
export interface Event { id: number; what: string; title: string; application_id: number | null; thread_id: string; fixed: number; starts_at: number | null; ends_at: number | null; due_at: number | null; minutes: number; link: string; evidence: string; status: string; calendar_id: string | null; calendar_own: number; job_title: string | null }
export const MAIL_KIND: Record<string, string> = { confirmation: "Confirmation", recruiter: "Recruiter", interview: "Interview", assessment: "Assessment", rejection: "Rejection", offer: "Offer", application: "Application", reply: "Reply", follow_up: "Follow-up", networking: "Networking", withdrawal: "Withdrawal" };
