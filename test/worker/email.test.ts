import { describe, expect, it, vi } from "vitest";
import { ai } from "../../src/ai";
import { addApplied, alreadyApplied, recordApplied } from "../../src/applied";
import { vaultPut } from "../../src/crypto";
import { getJob, moveApp } from "../../src/db";
import { bodyText, connectUrl, finishConnect } from "../../src/gmail";
import { think } from "../../src/queue";
import { claim, finish, thinkWithApi } from "../../src/thinking";
import { runTask, tick } from "../../src/tick";
import { actions, answerNext, call, env, job, profile, ready, status, web } from "./help";

const calendarOn = () => env.DB.prepare("INSERT INTO calendar_sync (id, granted) VALUES (1, 1)").run();
const applied = async (over = {}) => recordApplied(env, (await getJob(env, await job(over)))!, "Alex");
const repeat = async (print: string) => alreadyApplied(env, (await getJob(env, await job({ fingerprint: print })))!);
const text = "Unfortunately we are moving forward with other candidates.";
const mail = async (_apps: number[] = [], body = text) => {
  await env.DB.prepare("INSERT INTO emails (id, thread_id, sender, subject, received_at, kind, created_at) VALUES ('m1', 't1', 'hr@beta.example', 'Your application', ?, 'unread', 1)").bind(Date.now()).run();
  await think(env, "email", "m1", { subject: "Your application", text: body });
};
const reading = (o: object) => ({ kind: "rejection", applicationId: null, confidence: "high", evidence: text, summary: "They said no.", needsReply: false, suggestedReply: "", jobs: [], people: [], schedule: [], candidateApplied: true, company: "", role: "", ...o });

describe("email", () => {
  it("updates the status on clear evidence", async () => {
    await ready(); const id = await applied(); await mail([id]);
    await answerNext(reading({ applicationId: id }));
    expect(await status(id)).toBe("rejected"); expect(await actions()).toEqual([]);
    expect((await call("/stats")).body.applications).toMatchObject([{ id, status: "rejected", stages: "submitted,rejected" }]);
  });
  it.each([["low confidence", { confidence: "medium" }], ["a quote that isn't in the email", { evidence: "You are hired" }]])("asks instead on %s", async (_n, o) => {
    await ready(); const id = await applied(); await mail([id]);
    await answerNext(reading({ applicationId: id, ...o }));
    expect(await status(id)).toBe("submitted"); expect(await actions("status_check")).toHaveLength(1);
  });
  it("ignores an application Claude was not offered", async () => {
    await ready(); const id = await applied(); await env.DB.prepare("UPDATE applications SET status = 'withdrawn'").run(); await mail();
    await answerNext(reading({ applicationId: id }));
    expect(await status(id)).toBe("withdrawn");
  });
  it("shows an interview request until Alex answers it, with a draft and no reply sent", async () => {
    await ready(); const id = await applied(); await mail([id], "Can we talk on Tuesday?");
    await answerNext(reading({ kind: "interview", applicationId: id, evidence: "Can we talk on Tuesday?", needsReply: true, suggestedReply: "Thanks." }));
    expect(await status(id)).toBe("interview");
    expect((await call("/emails")).body.unanswered).toMatchObject([{ id: "m1", suggested_reply: "Thanks." }]);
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
  it("asks Google to read mail and add events, and accepts each sign-in once", async () => {
    const url = new URL(await connectUrl(env, "https://alexanderk.dev"));
    expect(url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/calendar.events.owned");
    web({ "oauth2.googleapis.com/token": { access_token: "a", refresh_token: "r", scope: "https://www.googleapis.com/auth/gmail.readonly" } });
    const state = url.searchParams.get("state")!;
    await expect(finishConnect(env, "https://alexanderk.dev", "code", "wrong")).rejects.toThrow();
    await finishConnect(env, "https://alexanderk.dev", "code", state);
    await expect(finishConnect(env, "https://alexanderk.dev", "code", state)).rejects.toThrow();
    expect((await call("/settings")).body).toMatchObject({ gmail: true, calendar: false });
  });
});

describe("applications Alex sent without the agent", () => {
  const DAY = 86_400_000;
  /** A Gmail inbox. Each email: days ago, sender, subject, text */
  const inbox = (mails: [number, string, string, string][]) => {
    const asked: string[] = [], b = (s: string) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_");
    vi.stubGlobal("fetch", vi.fn(async (input: any) => {
      const url = new URL(String(input.url ?? input));
      if (url.host === "oauth2.googleapis.com") return Response.json({ access_token: "a" });
      const id = url.pathname.match(/messages\/m(\d+)$/)?.[1];
      if (id) { const [ago, from, subject, body] = mails[Number(id)]!; return Response.json({ id: `m${id}`, threadId: `t${id}`, internalDate: String(Date.now() - ago * DAY), payload: { mimeType: "text/plain", headers: [{ name: "From", value: from }, { name: "Subject", value: subject }], body: { data: b(body) } } }); }
      const q = url.searchParams.get("q")!; asked.push(q);
      const after = Number(q.match(/after:(\d+)/)![1]) * 1000;
      const hits = mails.map((m, i) => ({ id: `m${i}`, at: Date.now() - m[0] * DAY })).filter((m) => m.at > after).sort((x, y) => y.at - x.at);   // newest first, like Gmail
      const from = Number(url.searchParams.get("pageToken") ?? 0);
      return Response.json({ messages: hits.slice(from, from + 100).map(({ id }) => ({ id })), ...(hits.length > from + 100 ? { nextPageToken: String(from + 100) } : {}) });
    }));
    return asked;
  };
  const connect = async (mails: [number, string, string, string][]) => { await ready({ agentEnabled: false }); await vaultPut(env, "gmail", "r"); await calendarOn(); return inbox(mails); };
  const read = (o: object) => { const { suggestedReply: _s, jobs: _j, ...r } = reading({ kind: "confirmation", ...o }); return r; };
  const apps = async () => (await env.DB.prepare("SELECT a.id, a.status, a.by_hand, a.submitted_at, j.company, j.title FROM applications a JOIN jobs j ON j.id = a.job_id ORDER BY a.id").all<any>()).results;
  const ago = (t: number) => Math.round((Date.now() - t) / DAY);
  const T = "Thank you for applying to Beta for the Developer role.", NO = "We will not move forward with your application at Beta for Developer.";

  it("goes back two months, reads everything in batches, and then only looks at new mail", async () => {
    const asked = await connect([[70, "x@beta.example", "Too old", T], ...Array.from({ length: 130 }, (_, i): [number, string, string, string] => [1 + (i % 59), "x@beta.example", `Mail ${i}`, T])]);
    for (let i = 0; i < 4; i++) await tick(env);
    const n = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM emails").first<any>()).n;
    expect(await n()).toBe(130);
    expect(await env.DB.prepare("SELECT imported, behind FROM mail_sync").first()).toEqual({ imported: 1, behind: 0 });
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM thinking WHERE kind = 'import'").first<any>()).n).toBe(13);
    expect((await call("/settings")).body.mail).toEqual({ imported: true, found: 130, unread: 130 });
    await tick(env);   // caught up: from now on every 15 minutes
    const before = asked.length; await tick(env); expect(asked).toHaveLength(before);
    expect(ago(Number(asked.at(-1)!.match(/after:(\d+)/)![1]) * 1000)).toBe(2);
    expect(await n()).toBe(130);
  });
  it("adds an application, then follows its later emails, without old to-dos", async () => {
    await connect([[50, "no-reply@beta.example", "Thanks for applying", T], [40, "hr@beta.example", "Interview", "Beta would like to talk about the Developer role."], [30, "hr@beta.example", "Update", NO]]);
    await tick(env);
    const { problem } = await answerNext({ readings: [
      read({ emailId: "m0", company: "Beta", role: "Developer", evidence: T }), read({ emailId: "m1", kind: "interview", company: "Beta", role: "Developer", evidence: "Beta would like to talk about the Developer role." }), read({ emailId: "m2", kind: "rejection", company: "Beta", role: "Developer", evidence: NO })] });
    expect(problem).toBeNull();
    const [a, ...more] = await apps();
    expect(more).toEqual([]);
    expect(a).toMatchObject({ company: "Beta", title: "Developer", status: "rejected", by_hand: 1 }); expect(ago(a.submitted_at)).toBe(50);
    const seen = (await call(`/applications/${a.id}`)).body;
    expect(seen.history.map((e: any) => [e.to_status, ago(e.at)])).toEqual([["submitted", 50], ["interview", 40], ["rejected", 30]]);
    expect(seen.emails).toHaveLength(3);
    expect(await actions()).toEqual([]);
  });
  it("gets the same result when the rejection is read before the confirmation", async () => {
    await connect([[50, "a@beta.example", "Thanks", T], [30, "a@beta.example", "Update", NO]]); await tick(env);
    const input = JSON.parse((await env.DB.prepare("SELECT input FROM thinking").first<any>()).input); input.emails.reverse();
    await env.DB.prepare("UPDATE thinking SET input = ?").bind(JSON.stringify(input)).run();
    await answerNext({ readings: [read({ emailId: "m0", company: "Beta", role: "Developer", evidence: T }), read({ emailId: "m1", kind: "rejection", company: "Beta", role: "Developer", evidence: NO })] });
    const [a, ...more] = await apps(); expect(more).toEqual([]);
    expect(a.status).toBe("rejected"); expect(ago(a.submitted_at)).toBe(50);
  });
  it("adds nothing on weak evidence, made-up names, or a recruiter's first contact", async () => {
    await connect([[20, "a@x.example", "One", T], [20, "a@x.example", "Two", T], [20, "a@x.example", "Three", T]]); await tick(env);
    await answerNext({ readings: [read({ emailId: "m0", company: "Beta", role: "Developer", evidence: T, confidence: "medium" }), read({ emailId: "m1", company: "Gamma", role: "Developer", evidence: T }), read({ emailId: "m2", kind: "interview", company: "Beta", role: "Developer", evidence: T, candidateApplied: false })] });
    expect(await apps()).toEqual([]);
    const [item, ...more] = await actions(); expect(more).toEqual([]);
    expect(item.title).toBe("Did you apply here? Developer at Beta");
    expect((await call(`/actions/${item.id}/add`, "POST", {})).status).toBe(200);
    expect(await apps()).toMatchObject([{ company: "Beta", status: "submitted", by_hand: 1 }]); expect(await actions()).toEqual([]);
  });
  it("sends back an answer that skips an email", async () => {
    await connect([[20, "a@x.example", "One", T]]); await tick(env);
    expect((await answerNext({ readings: [] })).problem).toMatch(/m0/);
  });
  it("tells Alex about a recent interview request", async () => {
    const hi = "Beta would like to interview you for Developer.";
    await connect([[3, "a@beta.example", "Hello", hi]]); await tick(env);
    await answerNext({ readings: [read({ emailId: "m0", kind: "interview", company: "Beta", role: "Developer", evidence: hi })] });
    expect(await apps()).toMatchObject([{ status: "interview" }]);
  });
  it("counts them when checking for repeats, also with a shortened or missing title", async () => {
    await ready();
    const add = (company: string, role: string) => addApplied(env, { company, role, status: "submitted", at: 1, url: "", note: "" });
    const seen = await job({ company: "Beta Inc.", title: "Developer", fingerprint: "beta|developer" });
    await add("Beta", "Developer"); await add("Gamma", "");
    expect((await env.DB.prepare("SELECT status FROM jobs WHERE id = ?").bind(seen).first<any>()).status).toBe("applying");
    for (const [print, blocked] of [["beta|developer", true], ["beta|developer billing", true], ["beta|designer", false], ["gamma|anything", true], ["betamax|developer", false]] as const) {
      expect(Boolean(await repeat(print)), print).toBe(blocked);
    }
  });
  it("uses the job on the list when an email confirms it, so the description is kept", async () => {
    await connect([[2, "a@beta.example", "Thanks", T]]);
    const id = await job({ title: "Developer", fingerprint: "beta|developer", status: "saved" }); await tick(env);
    await answerNext({ readings: [read({ emailId: "m0", company: "Beta", role: "Developer", evidence: T })] });
    const [a, ...more] = await apps(); expect(more).toEqual([]);
    expect((await call(`/applications/${a.id}`)).body.job).toMatchObject({ id, description: "We need C#.", status: "applying" });
  });
  it("fills in the position when a later email names it", async () => {
    const t = "Thank you for applying to Beta."; await connect([[20, "a@beta.example", "Thanks", t], [10, "a@beta.example", "Update", NO]]); await tick(env);
    await answerNext({ readings: [read({ emailId: "m0", company: "Beta", evidence: t }), read({ emailId: "m1", kind: "rejection", company: "Beta", role: "Developer", evidence: NO })] });
    expect(await apps()).toMatchObject([{ title: "Developer", status: "rejected" }]);
  });
  it("asks when an email shortens the company's name, instead of adding a second application", async () => {
    const t = "Beta has invited you to a test for the Developer role.";
    await connect([[2, "a@beta.example", "Your test", t], [1, "a@beta.example", "Your test", t]]);
    const first = (await addApplied(env, { company: "Beta Trading", role: "Developer", status: "submitted", at: 1, url: "", note: "" }))!;
    await tick(env);
    await answerNext({ readings: ["m0", "m1"].map((emailId) => read({ emailId, kind: "assessment", company: "Beta", role: "Developer", evidence: t })) });
    expect(await apps()).toMatchObject([{ id: first.id, status: "submitted" }]);
    const [item, ...more] = await actions(); expect(more).toEqual([]);
    expect(item).toMatchObject({ kind: "status_check", application_id: first.id }); expect(JSON.parse(item.payload)).toMatchObject({ suggestedStatus: "assessment" });
    expect(await repeat("beta|developer")).toBeTruthy();
    expect(await repeat("betamax|developer")).toBeNull();
  });
  it("links an interview request that names the job but doesn't say Alex applied, even if it is read first", async () => {
    const hi = "We would like to interview you for Developer at Beta.";
    await connect([[20, "a@beta.example", "Thanks", T], [2, "b@beta.example", "Interview", hi]]); await tick(env);
    await answerNext({ readings: [read({ emailId: "m1", kind: "interview", company: "Beta", role: "Developer", evidence: hi, candidateApplied: false }), read({ emailId: "m0", company: "Beta", role: "Developer", evidence: T })] });
    const [a] = await apps(); expect(a.status).toBe("interview");
    expect((await call(`/applications/${a.id}`)).body.emails).toHaveLength(2);
  });
  it("joins two entries for one application", async () => {
    await ready();
    const add = async (company: string, status: string, at: number) => (await addApplied(env, { company, role: "Developer", status, at, url: "", note: "" }))!.id;
    const a = await add("Beta Trading", "submitted", 5), b = await add("Beta", "assessment", 9);
    await env.DB.prepare("INSERT INTO emails (id, thread_id, sender, subject, received_at, kind, created_at, application_id) VALUES ('m1', 't1', 'x', 'x', 9, 'assessment', 1, ?)").bind(b).run();
    expect((await call(`/applications/${b}/join`, "POST", { into: a })).status).toBe(200);
    expect(await apps()).toMatchObject([{ id: a, status: "assessment", submitted_at: 5, company: "Beta Trading" }]);
    const seen = (await call(`/applications/${a}`)).body; expect(seen.emails).toHaveLength(1);
    expect(seen.history.map((e: any) => e.to_status)).toEqual(["submitted", "assessment"]);
    const mine = { id: await applied({ fingerprint: "gamma|developer" }) };
    expect((await call(`/applications/${mine.id}/join`, "POST", { into: a })).status).toBe(400);
  });
  it("asks which one when two applications could fit", async () => {
    await connect([[5, "a@beta.example", "Update", "Beta will not move forward."]]);
    for (const role of ["Developer", "Designer"]) await addApplied(env, { company: "Beta", role, status: "submitted", at: 1, url: "", note: "" });
    await tick(env); await answerNext({ readings: [read({ emailId: "m0", kind: "rejection", company: "Beta", evidence: "Beta will not move forward." })] });
    expect((await apps()).map((a) => a.status)).toEqual(["submitted", "submitted"]);
    expect((await actions("status_check"))[0].title).toMatch(/^Which application/);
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
  it("looks for no jobs while paused", async () => { await ready({ agentEnabled: false }); await job({ status: "new" }); await tick(env); expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM runs").first<any>()).n).toBe(0); });
  it("a failing task is recorded and tried again next time", async () => {
    await runTask(env, "discovery", 60_000, async () => { throw new Error("boom"); });
    expect((await call("/activity")).body.runs[0]).toMatchObject({ status: "error", error: "boom" });
  });
  it("asks Alex to reconnect when Gmail access ends", async () => {
    await ready(); await calendarOn(); await vaultPut(env, "gmail", "old"); web({ "oauth2.googleapis.com/token": Response.json({ error: "invalid_grant" }, { status: 400 }) });
    await tick(env); await tick(env);
    expect(await actions("system")).toHaveLength(1);
  });
});

describe("dashboard API", () => {
  it("keeps a profile saved before these details existed, and an old tab can't erase them", async () => {
    await ready();
    const old: any = profile(); for (const k of ["middleName", "preferredName", "address1", "address2", "zip"]) delete old.contact[k];
    delete old.workAuthorization.over18; delete old.preferences.noticePeriod; delete old.preferences.heardAbout;
    await env.DB.prepare("UPDATE profile SET value = ?").bind(JSON.stringify(old)).run();
    const read = (await call("/profile")).body.profile;
    expect(read.confirmed).toBe(true);
    expect(read.value).toMatchObject(old);
    expect(read.value.contact.zip).toBe("");
    expect((await call("/profile", "PUT", profile())).status).toBe(200);
    expect((await call("/profile", "PUT", old)).status).toBe(200);
    expect((await call("/profile")).body.profile.value).toEqual(profile());
    expect((await call("/profile", "PUT", null)).status).toBe(400);
  });

  it("takes a PDF resume, queues it, and turns away other files", async () => {
    const form = (body: string) => { const d = new FormData(); d.set("file", new File([body], "my résumé.pdf")); d.set("label", "Main"); return d; };
    expect((await call("/resumes", "POST", form("<html>"))).status).toBe(400);
    expect((await call("/resumes", "POST", form("%PDF-1.7 x"))).status).toBe(200);
    expect((await call("/profile")).body).toMatchObject({ reading: true, profile: null, resumes: [{ label: "Main", is_default: 1 }] });
  });
  it("explains bad settings and bad answers", async () => {
    await ready();
    expect((await call("/settings", "PUT", { minScore: 500 })).status).toBe(400);
    expect((await call("/sources", "POST", { url: "https://www.linkedin.com/company/x" })).body.error).toMatch(/forbids bots/);
    expect((await call("/nope")).status).toBe(404);
  });
  it("shows an overview", async () => {
    await ready(); const id = await applied(); await moveApp(env, id, "submitted", "interview");
    expect((await call("/overview")).body.counts).toMatchObject({ total: 1, waiting: 1, interviews: 1, offers: 0 });
  });
  it("records jobs applied to by hand", async () => {
    await ready();
    expect((await call("/jobs", "POST", { url: "https://www.linkedin.com/jobs/view/7", company: "Delta", title: "Developer", alreadyApplied: true })).status).toBe(200);
    expect((await call("/applications")).body[0]).toMatchObject({ company: "Delta", status: "submitted" });
  });
});
