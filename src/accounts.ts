/**
 * Accounts on employer sites that need one (Workday).
 *
 * Workday's account page carries a field and a click check meant to keep bots
 * out, so the agent never presses Create Account or Sign In. It opens a real
 * browser window with the email and password filled in, Alex presses the
 * button, and the agent carries on with the signed-in cookies.
 * Passwords and cookies stay in the vault: never in a log, an error or
 * anything Claude is given.
 */
import { acquire, chromium, endpointURLString, type Page } from "@cloudflare/playwright";
import { vaultDelete, vaultGet, vaultHas, vaultPut } from "./crypto";
import { addAction, getJob, getProfile, log, moveApp, type AppRow, type JobRow } from "./db";
import type { Env } from "./env";
import { verifyLink } from "./gmail";
import { MINUTE, now } from "./util";
import { begin, settle } from "./workday";

export interface Account { id: number; host: string; company: string; email: string; url: string; session_id: string | null; session_until: number; signed_in_at: number | null }
const WINDOW = 10 * MINUTE;

/** "acme.wd5" from a Workday job's ID */
export const hostOf = (job: Pick<JobRow, "external_id">) => job.external_id.split("/")[0]!.toLowerCase();
export const accountById = (env: Env, id: number) => env.DB.prepare("SELECT * FROM employer_accounts WHERE id = ?").bind(id).first<Account>();
const accountFor = (env: Env, host: string) => env.DB.prepare("SELECT * FROM employer_accounts WHERE host = ?").bind(host).first<Account>();
const passwordKey = (host: string) => `password:${host}`, cookieKey = (host: string) => `cookies:${host}`;

/** 20 characters, always with a small letter, a capital, a digit and a symbol, which is what Workday asks for */
export function newPassword(): string {
  const sets = ["abcdefghijkmnpqrstuvwxyz", "ABCDEFGHJKLMNPQRSTUVWXYZ", "23456789", "!@#$%*-"], all = sets.join("");
  const random = (n: number) => { const limit = Math.floor(2 ** 32 / n) * n, x = new Uint32Array(1); do crypto.getRandomValues(x); while (x[0]! >= limit); return x[0]! % n; };
  const out = [...sets, ...Array.from({ length: 16 }, () => all)].map((s) => s[random(s.length)]!);
  for (let i = out.length - 1; i > 0; i--) { const j = random(i + 1); [out[i], out[j]] = [out[j]!, out[i]!]; }
  return out.join("");
}

export const readPassword = (env: Env, a: Account) => vaultGet(env, passwordKey(a.host));
export const setPassword = (env: Env, a: Account, password: string) => vaultPut(env, passwordKey(a.host), password);
export async function loadCookies(env: Env, host: string): Promise<object | undefined> {
  const saved = await vaultGet(env, cookieKey(host)).catch(() => null);
  return saved ? JSON.parse(saved) as object : undefined;
}
export async function saveCookies(env: Env, host: string, page: Page) {
  await vaultPut(env, cookieKey(host), JSON.stringify(await page.context().storageState()));
}

/** Sets an application aside until Alex has signed in. One request covers every application at that employer. */
export async function askToSignIn(env: Env, app: AppRow, job: JobRow): Promise<"asked" | "refused"> {
  const host = hostOf(job), profile = await getProfile(env);
  await env.DB.prepare("INSERT INTO employer_accounts (host, company, email, url, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING").bind(host, job.company, profile!.value.contact.email, job.url, now()).run();
  const account = (await accountFor(env, host))!;
  // Asking again right after a sign-in would go round in circles
  if (account.signed_in_at && account.signed_in_at > now() - 3 * MINUTE) return "refused";
  if (!await vaultHas(env, passwordKey(host))) await setPassword(env, account, newPassword());
  await vaultDelete(env, cookieKey(host));
  await env.DB.prepare("UPDATE employer_accounts SET url = ? WHERE id = ?").bind(job.url, account.id).run();
  await moveApp(env, app.id, app.status, "sign_in", `${job.company} needs you to sign in`);
  await addAction(env, { kind: "sign_in", title: `Sign in to ${job.company}'s Workday site`, detail: account.signed_in_at ? "Workday signed the agent out. Sign in again and it carries on." : "Your email and a new password are filled in for you. Press Create Account, or Sign In if you already have an account there.", dedupe: `sign_in:${host}`, payload: { account: account.id } });
  return "asked";
}

const applyPage = (a: Account) => `${a.url.replace(/\/+$/, "")}/apply/applyManually`;

/** Types the email and password into empty boxes. Never the hidden box meant for bots, and never a button. */
async function fillIn(page: Page, email: string, password: string) {
  const byEmail = page.locator("[data-automation-id=SignInWithEmailButton]").filter({ visible: true }).first();
  if (await byEmail.count()) { await byEmail.click(); await page.waitForTimeout(800); }
  for (const [id, value] of [["email", email], ["password", password], ["verifyPassword", password]] as const) {
    const box = page.locator(`input[data-automation-id="${id}"]`).filter({ visible: true }).first();
    // The error is replaced, because Playwright's own would repeat the password
    if (await box.count() && !await box.inputValue()) await box.fill(value).catch(() => { throw new Error("The sign-in form could not be filled in"); });
  }
}

export interface WindowState { state: "open" | "signed_in" | "closed"; message: string }

/** The tab Alex is using. Connecting this way reaches the browser's own context, which stays when we disconnect. */
async function withWindow<T>(env: Env, sessionId: string, work: (page: Page) => Promise<T>): Promise<T> {
  const browser = await chromium.connectOverCDP(endpointURLString(env.BROWSER, { sessionId }));
  try {
    const context = browser.contexts()[0]!;
    const page = context.pages().at(-1) ?? await context.newPage();
    page.setDefaultTimeout(15_000);
    return await work(page);
  } finally {
    await browser.close().catch(() => undefined);   // only disconnects: the window stays open
  }
}

/** Opens a browser window on the sign-in page and returns an address where Alex can use it */
async function openWindow(env: Env, a: Account): Promise<string> {
  let id = a.session_until > now() ? a.session_id : null;
  if (id && !await env.BROWSER.getSession(id).catch(() => null)) id = null;
  if (!id) {
    id = (await acquire(env.BROWSER, { keep_alive: WINDOW })).sessionId;
    await env.DB.prepare("UPDATE employer_accounts SET session_id = ?, session_until = ? WHERE id = ?").bind(id, now() + 3 * WINDOW, a.id).run();
    try {
      const password = await readPassword(env, a);
      await withWindow(env, id, async (page) => {
        await page.setViewportSize({ width: 1100, height: 1000 });
        await page.goto(applyPage(a), { waitUntil: "domcontentloaded", timeout: 45_000 });
        if (await begin(page) === "signed_out") await fillIn(page, a.email, password ?? "");
      });
    } catch (e) { await closeWindow(env, a.id, id); throw e; }
  }
  const tab = (await env.BROWSER.devtools.listTargets(id)).find((t) => t.type === "page");
  // Whoever holds this address can use the window, so it is never saved or logged
  return (await env.BROWSER.getLiveView(id, { mode: "tab", ...(tab ? { targetId: tab.id } : {}), expiresInMs: 5 * MINUTE })).devtoolsFrontendUrl;
}

export async function closeWindow(env: Env, accountId: number, sessionId: string) {
  await env.DB.prepare("UPDATE employer_accounts SET session_id = NULL, session_until = 0 WHERE id = ?").bind(accountId).run();
  await env.BROWSER.closeSession(sessionId).catch(() => undefined);
}

/** Looks at the open window: opens the verification email, or notices that Alex has signed in */
async function checkWindow(env: Env, a: Account): Promise<WindowState> {
  const id = a.session_id;
  if (!id || a.session_until <= now()) { if (id) await closeWindow(env, a.id, id); return { state: "closed", message: "The window has closed. Open it again." }; }
  let seen: WindowState;
  try {
    seen = await withWindow(env, id, async (page): Promise<WindowState> => {
      let at = await settle(page, 2);
      // Signing in can lead to the candidate's home page or back to the job post instead of the form
      if (at === "unknown" && /\/userHome\b/i.test(page.url())) await page.goto(applyPage(a), { waitUntil: "domcontentloaded", timeout: 45_000 });
      if (at === "start" || /\/userHome\b/i.test(page.url())) at = await begin(page);
      if (at === "step" || at === "review" || at === "applied") { await saveCookies(env, a.host, page); return { state: "signed_in", message: "Signed in" }; }
      const text = await page.evaluate(() => document.body.innerText.slice(0, 5000)).catch(() => "");
      if (/verify your (email|account)|verification (email|link)|email (has been|was) sent|check your (email|inbox)/i.test(text)) {
        const link = await vaultHas(env, "gmail") ? await verifyLink(env, a.host, now() - 15 * MINUTE).catch(() => null) : null;
        if (link) {
          const used = await env.DB.prepare("INSERT INTO opened_links (url, at) VALUES (?, ?) ON CONFLICT DO NOTHING").bind(await digest(link), now()).run();
          if (used.meta.changes) {
            await page.goto(link, { waitUntil: "domcontentloaded", timeout: 45_000 });
            await page.waitForTimeout(2500);
            await page.goto(applyPage(a), { waitUntil: "domcontentloaded", timeout: 45_000 });
            if (await begin(page) === "signed_out") await fillIn(page, a.email, await readPassword(env, a) ?? "");
            return { state: "open", message: "Your email address is verified. Press Sign In in the window." };
          }
        }
        return { state: "open", message: "Waiting for the verification email. The agent opens it for you when it arrives in Gmail." };
      }
      if (at === "signed_out") await fillIn(page, a.email, await readPassword(env, a) ?? "");
      return { state: "open", message: "Press Create Account or Sign In in the window." };
    });
  } catch {
    if (await env.BROWSER.getSession(id).catch(() => null)) return { state: "open", message: "Checking the window…" };
    await closeWindow(env, a.id, id);
    return { state: "closed", message: "The window has closed. Open it again." };
  }
  if (seen.state === "signed_in") await signedIn(env, a, id);
  return seen;
}
const digest = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))), (b) => b.toString(16).padStart(2, "0")).join("");

/** Everything waiting for this employer carries on */
async function signedIn(env: Env, a: Account, sessionId: string) {
  await env.DB.batch([
    env.DB.prepare("UPDATE employer_accounts SET signed_in_at = ? WHERE id = ?").bind(now(), a.id),
    env.DB.prepare("UPDATE action_items SET status = 'done', resolved_at = ? WHERE dedupe = ? AND status = 'open'").bind(now(), `sign_in:${a.host}`),
  ]);
  const { results } = await env.DB.prepare("SELECT * FROM applications WHERE status = 'sign_in'").all<AppRow>();
  for (const app of results) {
    const job = await getJob(env, app.job_id);
    if (job?.kind === "workday" && hostOf(job) === a.host) await moveApp(env, app.id, "sign_in", app.approved_at ? "approved" : "queued", "Signed in", { attempts: 0, next_attempt_at: 0 });
  }
  await log(env, "signed in to an employer's site", a.company, { actor: "Alex" });
  await closeWindow(env, a.id, sessionId);
}

/** Runs every minute, in case the dashboard was closed before the sign-in finished */
export async function checkWindows(env: Env) {
  const { results } = await env.DB.prepare("SELECT * FROM employer_accounts WHERE session_id IS NOT NULL").all<Account>();
  for (const a of results) await windows.check(env, a);
}

export const windows = { open: openWindow, check: checkWindow };
