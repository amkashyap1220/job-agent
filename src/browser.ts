import { launch, type Page } from "@cloudflare/playwright";
import type { AppRow, JobRow, ResumeRow } from "./db";
import type { Env } from "./env";
import { findBlocker, readForm, type Blocker, type FileUpload, type PageField } from "./forms";

/** Career sites whose forms the agent may fill in. Everything else is prepared for Alex to send. */
export const FILLABLE = ["greenhouse", "lever", "ashby", "workday"];

export function applyUrl(job: Pick<JobRow, "kind" | "external_id" | "url">): string {
  const slash = job.external_id.lastIndexOf("/");
  const token = job.external_id.slice(0, slash), id = job.external_id.slice(slash + 1);
  // The hosted form, even when the employer's own page wraps it
  if (job.kind === "greenhouse") return `https://job-boards.greenhouse.io/${token}/jobs/${id}`;
  if (job.kind === "lever") return `https://jobs.lever.co/${token}/${id}/apply`;
  if (job.kind === "ashby") return `https://jobs.ashbyhq.com/${token}/${id}/application`;
  if (job.kind === "workday") return `${job.url.replace(/\/+$/, "")}/apply/applyManually`;
  return job.url;
}

async function withPage<T>(env: Env, work: (page: Page) => Promise<T>, cookies?: object): Promise<T> {
  const browser = await launch(env.BROWSER);
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 1600 }, ...(cookies ? { storageState: cookies as never } : {}) });
    page.setDefaultTimeout(15_000);
    return await work(page);
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/** Opens the application form, or says why a person is needed */
async function open(page: Page, job: JobRow): Promise<Blocker | null> {
  const res = await page.goto(applyUrl(job), { waitUntil: "domcontentloaded", timeout: 45_000 });
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => undefined);
  const blocker = await findBlocker(page, res?.status());
  // Workday's sign-in page is dealt with in src/accounts.ts
  if (blocker && !(job.kind === "workday" && blocker.kind === "login")) return blocker;
  if (res && res.status() >= 400) return { kind: "blocked", message: `The application page answered ${res.status()}. The job may be closed.` };
  return null;
}

async function readFields(env: Env, job: JobRow): Promise<{ blocker: Blocker } | { fields: PageField[] }> {
  return withPage(env, async (page) => {
    const blocker = await open(page, job);
    return blocker ? { blocker } : { fields: await readForm(page) };
  });
}

export async function loadResume(env: Env, resume: ResumeRow): Promise<FileUpload> {
  const file = await env.FILES.get(resume.r2_key);
  if (!file) throw new Error("The resume file is missing");
  const { Buffer } = await import("node:buffer");
  return { name: resume.file_name, mimeType: "application/pdf", buffer: Buffer.from(await file.arrayBuffer()) };
}

export async function saveScreenshot(env: Env, page: Page, app: AppRow, name: string): Promise<string> {
  const key = `screenshots/${app.id}/${Date.now()}-${name}.jpg`;
  await env.FILES.put(key, await page.screenshot({ fullPage: true, type: "jpeg", quality: 70 }), { httpMetadata: { contentType: "image/jpeg" } });
  return key;
}

export const browser = { withPage, open, readFields };
