/** A push to Alex's phone or chat when something needs them. It says how many, never what. */
import { vaultGet } from "./crypto";
import { log } from "./db";
import type { Env } from "./env";
import { errorText, now } from "./util";

export async function notify(env: Env): Promise<void> {
  const { results } = await env.DB.prepare("SELECT id FROM action_items WHERE status = 'open' AND notified_at IS NULL").all<{ id: number }>();
  if (!results.length) return;
  const address = await vaultGet(env, "webhook");
  if (!address) return;
  // Mark first: one missed message is better than the same one every minute
  await env.DB.prepare("UPDATE action_items SET notified_at = ? WHERE status = 'open' AND notified_at IS NULL").bind(now()).run();
  try { await send(address, `Job agent: ${results.length} new ${results.length === 1 ? "item needs" : "items need"} you. https://alexanderk.dev/private/jobs/#/actions`); }
  catch (e) { await log(env, "could not send a notification", errorText(e), { level: "warn" }); }
}

export async function send(address: string, text: string) {
  // Discord wants content, Slack wants text, ntfy takes plain text
  const plain = new URL(address).hostname.includes("ntfy");
  const res = await fetch(address, { method: "POST", redirect: "error", headers: { "Content-Type": plain ? "text/plain" : "application/json" }, body: plain ? text : JSON.stringify({ content: text, text }), signal: AbortSignal.timeout(10_000) });
  await res.body?.cancel();
  if (!res.ok) throw new Error(`The notification service answered ${res.status}`);
}
