import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet } from "jose";
import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { whoIsAsking } from "../../src/auth";
import { vaultGet, vaultPut } from "../../src/crypto";
import { log } from "../../src/db";
import { env } from "./help";

let key: CryptoKey, otherKey: CryptoKey, keys: ReturnType<typeof createLocalJWKSet>;
beforeAll(async () => {
  const pair = await generateKeyPair("RS256"); key = pair.privateKey; otherKey = (await generateKeyPair("RS256")).privateKey;
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), alg: "RS256" }] });
});
const token = (claims: Record<string, unknown>, o: { aud?: string; iss?: string; exp?: string; key?: CryptoKey } = {}) =>
  new SignJWT(claims).setProtectedHeader({ alg: "RS256" }).setIssuer(o.iss ?? "https://team.example.com").setAudience(o.aud ?? "aud").setIssuedAt().setExpirationTime(o.exp ?? "5m").sign(o.key ?? key);
const ask = (t?: string, host = "alexanderk.dev") => new Request(`https://${host}/jobs/`, t ? { headers: { "Cf-Access-Jwt-Assertion": t } } : {});

describe("login", () => {
  it("lets in the owner and the scheduled task, and tells them apart", async () => {
    expect(await whoIsAsking(ask(await token({ email: "Alex@Example.com" })), env, keys)).toEqual({ kind: "owner", email: "alex@example.com" });
    expect(await whoIsAsking(ask(await token({ common_name: "agent.access" })), env, keys)).toEqual({ kind: "agent" });
  });
  it.each([
    ["no token", async () => undefined], ["another person", () => token({ email: "x@example.com" })], ["another app", () => token({ email: "alex@example.com" }, { aud: "other" })],
    ["another team", () => token({ email: "alex@example.com" }, { iss: "https://evil.example.com" })], ["an expired token", () => token({ email: "alex@example.com" }, { exp: "-1m" })],
    ["a forged signature", () => token({ email: "alex@example.com" }, { key: otherKey })], ["another service token", () => token({ common_name: "other.access" })], ["garbage", async () => "a.b.c"],
  ])("refuses %s", async (_name, make) => { expect(await whoIsAsking(ask(await make()), env, keys)).toBeNull(); });
  it("refuses everyone until it is set up", async () => {
    const good = await token({ email: "alex@example.com" });
    for (const missing of ["ALLOWED_EMAIL", "ACCESS_AUD", "ACCESS_TEAM_DOMAIN"]) expect(await whoIsAsking(ask(good), { ...env, [missing]: undefined }, keys)).toBeNull();
  });
  it("ignores the development login on the real site", async () => { expect(await whoIsAsking(ask(), { ...env, DEV_LOGIN: "alex@example.com" }, keys)).toBeNull(); });
  it("serves nothing without a login, not even the dashboard's files", async () => {
    for (const path of ["/jobs", "/jobs/", "/jobs/index.html", "/jobs/api/overview", "/jobs/agent/work"]) {
      const res = await (exports as any).default.fetch(`https://alexanderk.dev${path}`);
      expect(res.status, path).toBe(403);
      expect(await res.text()).toBe("Not signed in");
      expect(res.headers.get("Cache-Control")).toContain("no-store");
    }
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
