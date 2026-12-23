import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { isAgent, isLocal } from "../../src/auth";
import { vaultGet, vaultPut } from "../../src/crypto";
import { log } from "../../src/db";
import { env } from "./help";

const KEY = "test-key-test-key-test-key-test-key";
const at = (path: string, init?: RequestInit) => new Request(`https://alexanderk.dev${path}`, { redirect: "manual", ...init });
const outside = (path: string, init?: RequestInit): Promise<Response> => (exports as any).default.fetch(at(path, init));
const website = (path: string, init?: RequestInit): Promise<Response> => (exports as any).Dashboard.fetch(at(path, init));

describe("who gets in", () => {
  it("never shows the dashboard or its data at a public address", async () => {
    for (const path of ["/jobs", "/jobs/", "/jobs/api/overview", "/private/jobs/", "/private/jobs/index.html", "/private/jobs/api/overview"]) {
      const res = await outside(path, { headers: { "X-Agent-Key": KEY } });
      expect([res.status, res.headers.get("Location"), await res.text()], path).toEqual([302, "/private/jobs/", ""]);
    }
  });
  it("shows the dashboard to the website, which has checked the PIN", async () => {
    const res = await website("/private/jobs/api/overview");
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
  });
  it("takes changes only from the dashboard's own page", async () => {
    const change = (headers: Record<string, string>) => website("/private/jobs/api/jobs/1/dismiss", { method: "POST", headers });
    expect((await change({})).status).toBe(403);
    expect((await change({ "X-Job-Agent": "1", Origin: "https://evil.example" })).status).toBe(403);
    expect((await change({ "X-Job-Agent": "1", Origin: "https://alexanderk.dev" })).status).toBe(200);
  });
  it("lets the scheduled task in with its key, and only that key", async () => {
    const work = (key?: string) => outside("/jobs/agent/work", { method: "POST", headers: key ? { "X-Agent-Key": key } : {} });
    expect(await (await work(KEY)).json()).toEqual({ work: [] });
    for (const wrong of [undefined, "x", KEY + "x", KEY.slice(1)]) expect((await work(wrong)).status).toBe(403);
  });
  it("refuses the task until a long enough key is set", async () => {
    for (const AGENT_KEY of [undefined, "", "short"]) expect(await isAgent(at("/jobs/agent/work", { headers: { "X-Agent-Key": AGENT_KEY ?? "" } }), { ...env, AGENT_KEY })).toBe(false);
  });
  it("ignores the development switch on the real site", () => {
    expect(isLocal(at("/jobs/"), { ...env, DEV_LOGIN: "yes" })).toBe(false);
    expect(isLocal(new Request("http://localhost:8787/"), { ...env, DEV_LOGIN: "yes" })).toBe(true);
  });
});

it("encrypts what it keeps in the vault, and ties each secret to its name", async () => {
  await vaultPut(env, "gmail", "token-123");
  const row = await env.DB.prepare("SELECT ciphertext FROM vault").first<{ ciphertext: string }>();
  expect(row!.ciphertext).not.toContain("token-123");
  expect(await vaultGet(env, "gmail")).toBe("token-123");
  await env.DB.prepare("UPDATE vault SET name = 'webhook'").run();
  await expect(vaultGet(env, "webhook")).rejects.toThrow();
});
it("keeps an audit log that can't be edited", async () => {
  await log(env, "test");
  await expect(env.DB.prepare("UPDATE activity SET event = 'x'").run()).rejects.toThrow(/append-only/);
  await expect(env.DB.prepare("DELETE FROM activity").run()).rejects.toThrow(/append-only/);
});
