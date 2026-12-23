import { describe, expect, it, vi } from "vitest";
import { ai } from "../../src/ai";
import { vaultPut } from "../../src/crypto";
import { moveApp } from "../../src/db";
import { bodyText, connectUrl, finishConnect } from "../../src/gmail";
import { think } from "../../src/queue";
import { claim, finish, thinkWithApi } from "../../src/thinking";
import { runTask, tick } from "../../src/tick";
import { queueApplication } from "../../src/workflow";
import { actions, answerNext, call, env, job, ready, status, web } from "./help";

const applied = async () => { const r = await queueApplication(env, await job(), "agent") as { id: number }; await moveApp(env, r.id, "queued", "submitted", "", { submitted_at: 1 }); return r.id; };
const text = "Unfortunately we are moving forward with other candidates.";
const mail = async (apps: number[], body = text) => {
  await env.DB.prepare("INSERT INTO emails (id, thread_id, sender, subject, received_at, kind, created_at) VALUES ('m1', 't1', 'hr@beta.example', 'Your application', 5, 'unread', 1)").run();
  await think(env, "email", "m1", { subject: "Your application", text: body, applications: apps.map((id) => ({ id })) });
};
const reading = (o: object) => ({ kind: "rejection", applicationId: null, confidence: "high", evidence: text, summary: "They said no.", needsReply: false, suggestedReply: "", jobs: [], ...o });

describe("email", () => {
  it("updates the status on clear evidence", async () => {
    await ready(); const id = await applied(); await mail([id]);
    await answerNext(reading({ applicationId: id }));
    expect(await status(id)).toBe("rejected"); expect(await actions()).toEqual([]);
    const stats = (await call("/rejections")).body;
    expect(stats).toMatchObject({ sent: 1, rows: [{ id }], byScore: [{ band: "80 to 89", sent: 1, rejected: 1, interviews: 0 }] });
  });
  it.each([["low confidence", { confidence: "medium" }], ["a quote that isn't in the email", { evidence: "You are hired" }]])("asks instead on %s", async (_n, o) => {
    await ready(); const id = await applied(); await mail([id]);
    await answerNext(reading({ applicationId: id, ...o }));
    expect(await status(id)).toBe("submitted"); expect(await actions("status_check")).toHaveLength(1);
  });
  it("ignores an application Claude was not offered", async () => {
    await ready(); const id = await applied(); await mail([]);
    await answerNext(reading({ applicationId: id }));
    expect(await status(id)).toBe("submitted");
  });
  it("always tells Alex about an interview, with a draft and no reply sent", async () => {
    await ready(); const id = await applied(); await mail([id], "Can we talk on Tuesday?");
    await answerNext(reading({ kind: "interview", applicationId: id, evidence: "Can we talk on Tuesday?", needsReply: true, suggestedReply: "Thanks." }));
    expect(await status(id)).toBe("interview");
    expect(JSON.parse((await actions("interview"))[0].payload)).toMatchObject({ suggestedReply: "Thanks." });
  });
  it("a confirmation settles an unverified application", async () => {
    await ready(); const id = await applied(); await env.DB.prepare("UPDATE applications SET status = 'unverified', submitted_at = NULL").run(); await mail([id], "We received your application");
    await answerNext(reading({ kind: "confirmation", applicationId: id, evidence: "We received your application" }));
    expect(await status(id)).toBe("submitted");
  });
  it("drops the email's text once it is read", async () => {
    await ready(); await mail([]); await answerNext(reading({ kind: "other" }));
    expect((await env.DB.prepare("SELECT input FROM thinking").first<any>()).input).toBe("");
  });
  it("reads both plain and HTML mail", () => {
    const b = (s: string) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_");
    expect(bodyText({ parts: [{ mimeType: "text/html", body: { data: b('<a href="https://x.example/1">Dev</a>') } }] })).toBe("Dev (https://x.example/1)");
    expect(bodyText({ mimeType: "text/plain", body: { data: b("hi") } })).toBe("hi");
  });
  it("asks Google for read-only access, and accepts each sign-in once", async () => {
    const url = new URL(await connectUrl(env, "https://alexanderk.dev"));
    expect(url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/gmail.readonly");
    web({ "oauth2.googleapis.com/token": { access_token: "a", refresh_token: "r" } });
    const state = url.searchParams.get("state")!;
    await expect(finishConnect(env, "https://alexanderk.dev", "code", "wrong")).rejects.toThrow();
    await finishConnect(env, "https://alexanderk.dev", "code", state);
    await expect(finishConnect(env, "https://alexanderk.dev", "code", state)).rejects.toThrow();
  });
});

describe("work for Claude", () => {
  it("waits safely when nobody comes, and is handed out again if an answer never arrives", async () => {
    await ready(); await mail([]);
    const [first] = await claim(env, 5);
    expect(await claim(env, 5)).toEqual([]);
    await env.DB.prepare("UPDATE thinking SET lease_until = 0").run();
    const [again] = await claim(env, 5);
    expect(again!.id).toBe(first!.id);
    for (let i = 0; i < 3; i++) { await env.DB.prepare("UPDATE thinking SET lease_until = 0").run(); await claim(env, 5); }
    expect(await actions("error")).toHaveLength(1);
    const [item] = await actions("error");
    await call(`/actions/${item.id}/retry`, "POST", {});
    expect(await claim(env, 5)).toHaveLength(1);
  });
  it("sends back an answer of the wrong shape with the reason", async () => {
    await ready(); await mail([]);
    const [row] = await claim(env, 1);
    expect(await finish(env, row!.id, { kind: "nonsense" })).toContain("kind");
    expect(await finish(env, 999, {})).toMatch(/no longer/);
  });
  it("never calls the paid API unless it is switched on, and stops at the monthly limit", async () => {
    await ready(); await mail([]);
    const e = { ...env, ANTHROPIC_API_KEY: "k" };
    await expect(ai.ask(e, (await call("/settings")).body.settings, {} as any)).rejects.toThrow(/switched off/);
    await call("/settings", "PUT", { ...(await call("/settings")).body.settings, thinking: "api", monthlyApiBudgetUsd: 1 });
    await env.DB.prepare("INSERT INTO ai_usage (at, purpose, model, input_tokens, output_tokens, cost_usd) VALUES (?, 'x', 'm', 1, 1, 2)").bind(Date.now()).run();
    expect(await thinkWithApi(e)).toBe(0);
    expect(await actions("system")).toHaveLength(1);
    expect(await claim(env, 1)).toHaveLength(1);
  });
  it("uses the same path for API answers", async () => {
    await ready({ thinking: "api" }); const id = await applied(); await mail([id]);
    vi.spyOn(ai, "ask").mockResolvedValue(reading({ applicationId: id }));
    expect(await thinkWithApi(env)).toBe(1); expect(await status(id)).toBe("rejected");
  });
});

describe("schedule", () => {
  it("runs a task once per interval and never twice at once", async () => {
    let runs = 0; const go = () => runTask(env, "discovery", 60_000, async () => { runs++; return "ok"; });
    await Promise.all([go(), go()]); await go();
    expect(runs).toBe(1);
  });
  it("does nothing while paused", async () => { await ready({ agentEnabled: false }); await job({ status: "new" }); await tick(env); expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM runs").first<any>()).n).toBe(0); });
  it("a failing task is recorded and tried again next time", async () => {
    await runTask(env, "discovery", 60_000, async () => { throw new Error("boom"); });
    expect((await call("/activity")).body.runs[0]).toMatchObject({ status: "error", error: "boom" });
  });
  it("asks Alex to reconnect when Gmail access ends", async () => {
    await ready(); await vaultPut(env, "gmail", "old"); web({ "oauth2.googleapis.com/token": Response.json({ error: "invalid_grant" }, { status: 400 }) });
    await tick(env); await tick(env);
    expect(await actions("system")).toHaveLength(1);
  });
});

describe("dashboard API", () => {
  it("takes a PDF resume, queues it, and turns away other files", async () => {
    const form = (body: string) => { const d = new FormData(); d.set("file", new File([body], "my résumé.pdf")); d.set("label", "Main"); return d; };
    expect((await call("/resumes", "POST", form("<html>"))).status).toBe(400);
    expect((await call("/resumes", "POST", form("%PDF-1.7 x"))).status).toBe(200);
    expect((await call("/profile")).body).toMatchObject({ reading: true, profile: null, resumes: [{ label: "Main", is_default: 1 }] });
  });
  it("explains bad settings and bad answers", async () => {
    await ready();
    expect((await call("/settings", "PUT", { minScore: 500 })).status).toBe(400);
    expect((await call("/sources", "POST", { url: "https://www.linkedin.com/company/x" })).body.error).toMatch(/not a career site/);
    expect((await call("/nope")).status).toBe(404);
  });
  it("shows an overview", async () => {
    await ready(); const id = await applied(); await moveApp(env, id, "submitted", "interview");
    expect((await call("/overview")).body.counts).toMatchObject({ total: 1, waiting: 1, interviews: 1, rejections: 0, offers: 0 });
  });
  it("records jobs applied to by hand", async () => {
    await ready();
    expect((await call("/jobs", "POST", { url: "https://www.linkedin.com/jobs/view/7", company: "Delta", title: "Developer", alreadyApplied: true })).status).toBe(200);
    expect((await call("/applications")).body[0]).toMatchObject({ company: "Delta", status: "submitted" });
  });
});
