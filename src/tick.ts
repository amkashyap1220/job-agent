/** The heartbeat: runs every minute and does whatever is due. Each task has its own lease, so runs never overlap. */
import { checkWindows } from "./accounts";
import { BOARD_SEARCH_EVERY, discover, queueBoardSearch, queueScoring } from "./discovery";
import { vaultHas } from "./crypto";
import { addAction, getSettings, log } from "./db";
import { readMail } from "./email";
import type { Env } from "./env";
import { GmailError } from "./gmail";
import { notify } from "./notify";
import type { Settings } from "./schema";
import { thinkWithApi } from "./thinking";
import { errorText, HOUR, MINUTE, now } from "./util";
import { applyStep } from "./workflow";

export type Task = "discovery" | "boards" | "email" | "apply" | "api";
export const TASKS: Task[] = ["email", "apply", "discovery", "boards", "api"];
const LEASE = 16 * MINUTE;   // longer than a cron run can last

/** Runs a task if it is due and nobody else is running it */
export async function runTask(env: Env, task: Task, every: number, work: () => Promise<string | null>): Promise<boolean> {
  const t = now();
  const mine = await env.DB.prepare("UPDATE tasks SET lease_until = ?1 WHERE name = ?2 AND next_at <= ?3 AND lease_until <= ?3").bind(t + LEASE, task, t).run();
  if (!mine.meta.changes) return false;
  const run = await env.DB.prepare("INSERT INTO runs (task, status, started_at) VALUES (?, 'running', ?) RETURNING id").bind(task, t).first<{ id: number }>();
  let wait = every;
  try {
    const summary = await work();
    // Minutes with nothing to do are not worth keeping
    if (summary === null) await env.DB.prepare("DELETE FROM runs WHERE id = ?").bind(run!.id).run();
    else await env.DB.prepare("UPDATE runs SET status = 'ok', summary = ?, finished_at = ? WHERE id = ?").bind(summary, now(), run!.id).run();
  } catch (e) {
    wait = Math.max(every, 15 * MINUTE);   // don't hammer something that is failing
    await env.DB.prepare("UPDATE runs SET status = 'error', error = ?, finished_at = ? WHERE id = ?").bind(errorText(e), now(), run!.id).run();
    await log(env, `${task} failed`, errorText(e), { level: "error" });
    if (e instanceof GmailError) await addAction(env, { kind: "system", title: "Gmail needs attention", detail: errorText(e), dedupe: "gmail" });
  } finally {
    await env.DB.prepare("UPDATE tasks SET next_at = ?, lease_until = 0 WHERE name = ?").bind(t + wait, task).run();
  }
  return true;
}

/** How often each task runs */
export const interval = (task: Task, s: Settings) => ({ discovery: s.searchEveryHours * HOUR, boards: BOARD_SEARCH_EVERY, email: s.emailEveryMinutes * MINUTE, apply: 0, api: 0 })[task];

export async function tick(env: Env) {
  const s = await getSettings(env);
  await env.DB.prepare("UPDATE runs SET status = 'error', error = 'Interrupted', finished_at = ?1 WHERE status = 'running' AND started_at < ?2").bind(now(), now() - LEASE).run();
  // A resume upload is read even while the agent is paused
  if (s.thinking === "api") await runTask(env, "api", 0, async () => { const n = await thinkWithApi(env); return n ? `Claude finished ${n} pieces of work` : null; });
  // Reading email has its own switch, and works while the agent is paused
  if (s.emailEnabled && await vaultHas(env, "gmail")) {
    const sync = await env.DB.prepare("SELECT behind FROM mail_sync").first<{ behind: number }>();
    await runTask(env, "email", !sync || sync.behind ? 0 : interval("email", s), () => readMail(env));
  }
  await checkWindows(env).catch((e) => log(env, "could not look at a sign-in window", errorText(e), { level: "warn" }));
  if (s.agentEnabled) {
    await runTask(env, "apply", 0, async () => { const n = await applyStep(env); return n ? `Worked on ${n} applications` : null; });
    await runTask(env, "discovery", interval("discovery", s), async () => { const found = await discover(env); return `${found}. Sent ${await queueScoring(env)} to Claude for scoring.`; });
    await runTask(env, "boards", interval("boards", s), () => queueBoardSearch(env));
  }
  if (s.notify) await notify(env);
}
