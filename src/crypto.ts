/** AES-256-GCM for the few secrets kept in the database (Gmail token, webhook address). */
import type { Env } from "./env";
import { now } from "./util";

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function key(env: Env) {
  const raw = env.MASTER_KEY ? unb64(env.MASTER_KEY) : new Uint8Array();
  if (raw.length !== 32) throw new Error("MASTER_KEY must be 32 random bytes in base64");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function vaultPut(env: Env, name: string, value: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  // The name is authenticated too, so one secret can't be swapped for another
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(name) }, await key(env), new TextEncoder().encode(value));
  await env.DB.prepare("INSERT INTO vault (name, ciphertext, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT (name) DO UPDATE SET ciphertext = ?2, updated_at = ?3")
    .bind(name, `${b64(iv)}.${b64(new Uint8Array(ct))}`, now()).run();
}

export async function vaultGet(env: Env, name: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT ciphertext FROM vault WHERE name = ?").bind(name).first<{ ciphertext: string }>();
  if (!row) return null;
  const [iv, ct] = row.ciphertext.split(".").map(unb64);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: iv!, additionalData: new TextEncoder().encode(name) }, await key(env), ct!);
  return new TextDecoder().decode(plain);
}

export const vaultHas = async (env: Env, name: string) => Boolean(await env.DB.prepare("SELECT 1 FROM vault WHERE name = ?").bind(name).first());
export const vaultDelete = (env: Env, name: string) => env.DB.prepare("DELETE FROM vault WHERE name = ?").bind(name).run();
