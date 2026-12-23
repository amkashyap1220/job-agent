import { beforeEach, describe, expect, it, vi } from "vitest";
import { askToSignIn, loadCookies, newPassword, windows } from "../../src/accounts";
import { browser } from "../../src/browser";
import { canVisit, findBoard } from "../../src/career";
import { vaultPut } from "../../src/crypto";
import { getApp, getJob, moveApp } from "../../src/db";
import { addLead, queueLeads } from "../../src/discovery";
import { hideLinks, verifyLink } from "../../src/gmail";
import type { Field } from "../../src/schema";
import { parseBoardUrl } from "../../src/sources";
import { wizard, type Guide, type Walk } from "../../src/workday";
import { applyStep } from "../../src/workflow";
import { actions, answerNext, call, env, job, ready, status, web } from "./help";

const WD = { kind: "workday", external_id: "beta.wd5/Ext/job/Chicago/Developer_R1", url: "https://beta.wd5.myworkdayjobs.com/Ext/job/Chicago/Developer_R1", title: "Developer", fingerprint: "beta|developer" };
const f = (key: string, label: string, o: Partial<Field> = {}): Field => ({ key, label, type: "text", required: true, options: [], ...o });
const start = async (over: object = {}) => { const id = await job({ ...WD, ...over }); return (await call(`/jobs/${id}/approve`, "POST", {})).body.id as number; };

/** A Workday form with these pages. Like the real walk, it stops at the first page with a gap. */
function form(pages: Field[][], o: { signedIn?: boolean; applied?: boolean; after?: string } = {}) {
  const s = { signedIn: o.signedIn ?? true, pressed: 0, walks: 0 };
  const page: any = {
    context: () => ({ storageState: async () => ({ cookies: [{ name: "s", value: "secret-cookie" }], origins: [] }) }),
    screenshot: async () => new Uint8Array([1]), url: () => "https://x/apply", waitForTimeout: async () => {}, on: (_: string, go: any) => go({ method: () => "POST", url: () => "https://x/submit" }),
    evaluate: async (fn: any) => (String(fn).includes("invalid") ? { text: s.pressed ? o.after ?? "Application Submitted" : "", url: "https://x/apply", invalid: false } : "form"),
    locator: () => { const l: any = { filter: () => l, last: () => l, count: async () => 1, click: async () => { s.pressed++; } }; return l; },
  };
  vi.spyOn(browser, "withPage").mockImplementation(async (_e, work) => work(page));
  vi.spyOn(browser, "open").mockResolvedValue(null);
  vi.spyOn(wizard, "walk").mockImplementation(async (_p, g: Guide) => {
    s.walks++;
    const w: Walk = { at: "review", message: "", fields: [], refused: [], gone: () => false };
    if (!s.signedIn) return { ...w, at: "signed_out", message: "" };
    if (o.applied) return { ...w, at: "applied", message: "Workday says you already applied for this job" };
    for (const p of pages) { w.fields.push(...p); if (p.filter((x) => { const a = g.decide([x])[x.key]; return x.required && !a; }).length) return { ...w, at: "open" }; }
    return w;
  });
  return s;
}

describe("Workday applications", () => {
  beforeEach(() => ready({ submitMode: "live", approval: "always" }));
  const pages = [[f("a/first", "First Name")], [f("b/badge", "What is your favorite tool?")], [f("c/agree", "I agree to the terms", { type: "checkbox" })]];
  const answer = (key: string, value: string) => ({ answers: [{ key, canAnswer: true, kind: "fact", values: [value], evidence: ["TypeScript"] }] });

  it("goes page by page through Claude and Alex, and is approved and sent once", async () => {
    const s = form(pages), id = await start();
    await applyStep(env); expect(await status(id)).toBe("thinking");
    expect((await answerNext(answer("b/badge", "TypeScript"))).problem).toBeNull();
    expect(await status(id)).toBe("queued"); expect(await actions("approval")).toEqual([]);
    await applyStep(env); expect(await status(id)).toBe("needs_input");
    const [q] = await actions("question");
    expect(q.title).toBe("I agree to the terms");
    await call(`/actions/${q.id}/answer`, "POST", { value: "Yes", scope: "always" });
    await applyStep(env); expect(await status(id)).toBe("awaiting_approval"); expect(s.pressed).toBe(0);
    expect((await call(`/applications/${id}`)).body.app.fields).toHaveLength(3);
    await call(`/applications/${id}/approve`, "POST", {});
    await applyStep(env); await applyStep(env);
    expect(await status(id)).toBe("submitted"); expect(s.pressed).toBe(1);
  });
  it("asks for the month again when Claude is also asked something", async () => {
    const id = await start(); form([[f("a/x", "Favorite tool?"), f("a/to", "To: Intern at Older")]]);
    vi.spyOn(wizard, "walk").mockResolvedValue({ at: "open", message: "", fields: [f("a/x", "Favorite tool?"), f("a/to", "To: Intern at Older")], refused: ["a/to"], gone: () => false });
    await applyStep(env);
    expect((await answerNext(answer("a/x", "TypeScript"))).problem).toBeNull();
    expect((await actions("question")).map((a) => a.title)).toEqual(["To: Intern at Older"]);
  });
  it("in test mode stops before submit", async () => {
    await ready(); const s = form([[f("a/first", "First Name")]]), id = await start();
    await applyStep(env); await call(`/applications/${id}/approve`, "POST", {}); await applyStep(env);
    expect(await status(id)).toBe("filled"); expect(s.pressed).toBe(0);
  });
  it("shows Alex the first one before sending, and sends later ones by itself", async () => {
    await ready({ submitMode: "live", approval: "known_answers" }); const s = form([[f("a/first", "First Name")]]), a = await start();
    await applyStep(env); await applyStep(env);
    expect(await status(a)).toBe("filled"); expect(s.pressed).toBe(0);
    await call(`/applications/${a}/send`, "POST", {}); await applyStep(env);
    expect(await status(a)).toBe("submitted");
    s.pressed = 0; const b = await start({ external_id: "beta.wd5/Ext/job/X/Tester_R2", title: "Tester", fingerprint: "beta|tester" });
    await applyStep(env); await applyStep(env);
    expect(await status(b)).toBe("submitted"); expect(s.pressed).toBe(1);
  });
  it("never sends a second time when nothing confirmed the first", async () => {
    const s = form([[f("a/first", "First Name")]], { after: "Loading" }), id = await start();
    await applyStep(env); await call(`/applications/${id}/approve`, "POST", {}); await applyStep(env); await applyStep(env);
    expect(await status(id)).toBe("unverified"); expect(s.pressed).toBe(1);
  });
  it("does not send another when Workday already has one", async () => {
    form([], { applied: true }); const id = await start(); await applyStep(env);
    expect(await status(id)).toBe("unverified"); expect((await actions("verify"))[0].title).toMatch(/^Applied already/);
  });
  it("waits for a sign-in once per employer, then carries on", async () => {
    const s = form([[f("a/first", "First Name")]], { signedIn: false }), a = await start(), b = await start({ external_id: "beta.wd5/Ext/job/X/Tester_R2", title: "Tester", fingerprint: "beta|tester" });
    await applyStep(env);
    expect([await status(a), await status(b)]).toEqual(["sign_in", "sign_in"]);
    const [item, ...more] = await actions("sign_in"); expect(more).toEqual([]);
    expect((await call(`/actions/${item.id}/done`, "POST", {})).status).toBe(400);
    expect(await status(a)).toBe("sign_in"); expect(s.pressed).toBe(0);
    // Asked again straight after signing in: hand it over instead of going round in circles
    await env.DB.prepare("UPDATE employer_accounts SET signed_in_at = ?").bind(Date.now()).run();
    await moveApp(env, a, "sign_in", "queued"); await applyStep(env);
    expect(await status(a)).toBe("manual");
  });
});

describe("employer accounts", () => {
  beforeEach(() => ready());
  it("makes strong passwords, and never the same one twice", () => {
    const all = Array.from({ length: 50 }, newPassword);
    expect(new Set(all).size).toBe(50);
    for (const p of all) { expect(p).toHaveLength(20); for (const re of [/[a-z]/, /[A-Z]/, /\d/, /[^\w]/]) expect(p).toMatch(re); }
  });
  it("keeps the password out of lists, logs and Claude's work, and shows it only on request", async () => {
    form([[f("a/first", "First Name")]], { signedIn: false }); const id = await start(); await applyStep(env);
    const [account] = (await call("/accounts")).body;
    expect(account).toMatchObject({ company: "Beta", host: "beta.wd5", email: "sam@example.com" });
    const { password } = (await call(`/accounts/${account.id}/password`, "POST", {})).body;
    expect(password).toHaveLength(20);
    const everything = JSON.stringify([(await call("/accounts")).body, (await call("/actions")).body, (await call("/overview")).body, (await call(`/applications/${id}`)).body, ...await Promise.all(["activity", "thinking", "vault", "action_items", "employer_accounts"].map(async (t) => (await env.DB.prepare(`SELECT * FROM ${t}`).all()).results))]);
    expect(everything).not.toContain(password);
    expect(everything).toContain("looked at a saved password");
    await call(`/accounts/${account.id}`, "PUT", { password: "my own password 1" });
    expect((await call(`/accounts/${account.id}/password`, "POST", {})).body.password).toBe("my own password 1");
  });
  it("keeps the same password when it asks again, and drops old cookies", async () => {
    form([], { signedIn: false }); const id = await start(); await applyStep(env);
    const get = async () => (await call("/accounts/1/password", "POST", {})).body.password, first = await get();
    await vaultPut(env, "cookies:beta.wd5", "{}");
    await askToSignIn(env, (await getApp(env, id))!, (await getJob(env, (await getApp(env, id))!.job_id))!);
    expect(await get()).toBe(first); expect(await loadCookies(env, "beta.wd5")).toBeUndefined();
  });
  it("does not say why a window failed to open", async () => {
    form([], { signedIn: false }); await start(); await applyStep(env);
    vi.spyOn(windows, "open").mockRejectedValue(new Error("secret detail"));
    const r = await call("/accounts/1/window", "POST", {});
    expect(r.status).toBe(400); expect(JSON.stringify(r.body)).not.toContain("secret detail");
  });
});

describe("verification email", () => {
  const b = (s: string) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_");
  const mail = (html: string) => web({ "oauth2.googleapis.com": { access_token: "a" }, "messages?": { messages: [{ id: "m1" }] }, "messages/m1": { payload: { mimeType: "multipart/alternative", parts: [{ mimeType: "text/html", body: { data: b(html) } }] } } });
  it("opens only a link to that employer's own site", async () => {
    await vaultPut(env, "gmail", "r");
    mail('<a href="https://beta.wd5.myworkdayjobs.com/Ext/activate/abc?x=1&amp;y=2">Verify</a>');
    expect(await verifyLink(env, "beta.wd5", 0)).toBe("https://beta.wd5.myworkdayjobs.com/Ext/activate/abc?x=1&y=2");
    for (const bad of ["https://evil.example/activate/abc", "https://beta.wd5.myworkdayjobs.com.evil.example/activate/a", "https://other.wd5.myworkdayjobs.com/Ext/activate/a", "http://beta.wd5.myworkdayjobs.com/activate/a"]) { mail(`<a href="${bad}">Verify</a>`); expect(await verifyLink(env, "beta.wd5", 0), bad).toBeNull(); }
  });
  it("hides account links from Claude", () => {
    expect(hideLinks("Go to https://beta.wd5.myworkdayjobs.com/Ext/activate/abc?x=1 now. Jobs: https://beta.wd5.myworkdayjobs.com/Ext/job/1")).toBe("Go to [account link] now. Jobs: https://beta.wd5.myworkdayjobs.com/Ext/job/1");
  });
});

describe("a company's own career page", () => {
  const html = (s: string) => new Response(s, { headers: { "Content-Type": "text/html" } });
  it("reads the job in a Workday address", () => {
    const at = (p: string) => parseBoardUrl(`https://beta.wd5.myworkdayjobs.com${p}`);
    expect(at("/en-US/Ext")).toEqual({ kind: "workday", token: "beta.wd5/Ext" });
    expect(at("/en-US/Ext/job/Chicago/Dev_R1/apply/applyManually?x=1")).toEqual({ kind: "workday", token: "beta.wd5/Ext", jobId: "job/Chicago/Dev_R1" });
    expect(at("/Ext/details/Dev_R1")).toEqual({ kind: "workday", token: "beta.wd5/Ext", jobId: "job/Dev_R1" });
  });
  it("finds the job system behind it, also one page further on", async () => {
    web({ "/robots.txt": new Response("", { status: 404 }), "/search-results": html('{"applyUrl":"https:\\/\\/bank.wd1.myworkdayjobs.com\\/Bank_Careers\\/job\\/A\\/Dev_1\\/apply"},{"applyUrl":"https:\\u002F\\u002Fbank.wd1.myworkdayjobs.com\\u002FBank_Careers\\u002Fjob\\u002FB\\u002FOps_2"}'), "one.example": html('<a href="/global/en/search-results">Search jobs</a><a href="https://other.example/jobs">x</a>') });
    expect(await findBoard("https://careers.one.example/global/en")).toEqual({ kind: "workday", token: "bank.wd1/Bank_Careers" });
  });
  it("adds it from Settings under the company's name", async () => {
    await ready();
    web({ "two.example": html('<a href="https://job-boards.greenhouse.io/beta/jobs/1">Dev</a>'), "/robots.txt": new Response("", { status: 404 }), "boards-api.greenhouse.io": { jobs: [] } });
    // The stand-in for the web looks at the first match, so robots.txt gets the page: no rules in it
    expect((await call("/sources", "POST", { url: "https://careers.two.example/" })).status).toBe(200);
    expect((await call("/sources")).body).toMatchObject([{ kind: "greenhouse", token: "beta", company: "two" }]);
  });
  it("stays away from sites that forbid bots, and from anything that isn't a public web page", () => {
    for (const u of ["https://www.linkedin.com/jobs/view/1", "https://indeed.com/x", "http://a.example/", "https://localhost/", "https://127.0.0.1/", "https://[::1]/", "https://a.example:8443/", "nonsense"]) expect(canVisit(u), u).toBe(false);
    expect(canVisit("https://careers.example.com/jobs")).toBe(true);
  });
  it("says what to do when the page can't be read", async () => {
    await ready(); web({ "/robots.txt": new Response("", { status: 404 }), "three.example": new Response("", { status: 403 }) });
    expect((await call("/sources", "POST", { url: "https://careers.three.example/" })).body.error).toMatch(/answered 403.*press Apply/);
  });
});

describe("jobs from alerts", () => {
  const lead = () => addLead(env, { title: "Developer", company: "Beta Inc", location: "Chicago", url: "https://www.linkedin.com/jobs/view/42" });
  const post = { "boards-api.greenhouse.io/v1/boards/beta/jobs": { jobs: [{ id: 7, title: "Developer", absolute_url: "https://job-boards.greenhouse.io/beta/jobs/7", location: { name: "Chicago" }, content: "Needs C#" }, { id: 8, title: "Designer", absolute_url: "x", content: "" }] } };
  const row = () => env.DB.prepare("SELECT * FROM jobs").first<any>();
  it("carry on at the employer's own site", async () => {
    await ready(); await lead(); web(post);
    expect(await queueLeads(env)).toBe(1); expect(await queueLeads(env)).toBe(0);
    await answerNext({ urls: ["https://www.linkedin.com/jobs/view/42", "https://job-boards.greenhouse.io/beta/jobs/7"] });
    expect(await row()).toMatchObject({ kind: "greenhouse", external_id: "beta/7", status: "new", description: "Needs C#" });
  });
  it.each([["another job", "https://job-boards.greenhouse.io/beta/jobs/8"], ["another company", "https://job-boards.greenhouse.io/gamma/jobs/7"], ["only the list of jobs", "https://job-boards.greenhouse.io/beta"]])("do not become %s", async (_n, url) => {
    await ready(); await lead(); web({ ...post, "boards/gamma/": post["boards-api.greenhouse.io/v1/boards/beta/jobs"] }); await queueLeads(env);
    await answerNext({ urls: [url] });
    expect(await row()).toMatchObject({ kind: "alert", status: "needs_description" }); expect((await row()).reason).toMatch(/Not found/);
  });
});

