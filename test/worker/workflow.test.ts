import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkAnswer, isSensitive, resolve } from "../../src/answers";
import { addApplied } from "../../src/applied";
import { browser } from "../../src/browser";
import { moveApp, updateApp } from "../../src/db";
import type { Field } from "../../src/schema";
import { applyStep, greenhouseFields, prepare, queueApplication, recover, remember, submit } from "../../src/workflow";
import { actions, answerNext, call, env, job, profile, ready, status, web } from "./help";

const f = (label: string, o: Partial<Field> = {}): Field => ({ key: label, label, type: "text", required: true, options: [], ...o });
const yn = { type: "select" as const, options: ["Yes", "No"] };
const solve = (fields: Field[], library: any[] = [], p = profile()) => resolve(fields, {}, p, library, "Beta");

describe("answers", () => {
  it("fills plain facts from the profile", () => {
    const r = solve([f("First Name"), f("Email"), f("LinkedIn Profile"), f("Resume/CV", { type: "file" }), f("Location (City)")]);
    expect(Object.values(r.answers).map((a) => a.value)).toEqual(["Sam", "sam@example.com", "https://www.linkedin.com/in/example", "resume", "Chicago, IL"]);
  });
  it("fits the mailing address to however the form splits it", () => {
    const values = (...labels: string[]) => Object.values(solve(labels.map((l) => f(l))).answers).map((a) => a.value);
    expect(values("Address Line 1", "Address Line 2", "City", "State/Province", "ZIP / Postal Code", "Country")).toEqual(["100 Example St", "Apt 4", "Chicago", "IL", "60601", "United States"]);
    expect(values("Street Address", "City", "Zip")).toEqual(["100 Example St, Apt 4", "Chicago", "60601"]);
    expect(values("Mailing Address")).toEqual(["100 Example St, Apt 4, Chicago, IL 60601"]);
    expect(values("Home address city", "Postcode")).toEqual(["Chicago", "60601"]);
    const pickOne = (label: string, options: string[]) => solve([f(label, { type: "select", options })]).answers[label]?.value;
    expect(pickOne("State", ["Indiana", "Illinois"])).toBe("Illinois");
    expect(pickOne("State", ["IN - Indiana", "IL - Illinois"])).toBe("IL - Illinois");
    expect(pickOne("Country", ["Canada", "United States of America"])).toBe("United States of America");
    expect(pickOne("State", ["Indiana"])).toBeUndefined();
  });
  it("asks Alex, never Claude, for an address that is not in the profile", () => {
    const p = profile(); Object.assign(p.contact, { address1: "", address2: "", zip: "" });
    const r = solve([f("Address"), f("Address line 1"), f("Zip code"), f("Address line 2", { required: false })], [], p);
    expect(r.answers).toEqual({}); expect(r.askClaude).toEqual([]); expect(r.askAlex).toHaveLength(3);
    expect(isSensitive("How would you address technical debt?")).toBe(false);
    expect(solve([f("Email Address")]).answers["Email Address"]!.value).toBe("sam@example.com");
  });
  it("uses the other common details only when they are filled in", () => {
    const qs = [f("Are you at least 18 years of age?", yn), f("Are you willing to relocate?", yn), f("How did you hear about this job?"), f("Notice period"), f("Desired salary"), f("When can you start?"), f("Preferred name")];
    expect(Object.keys(solve(qs).answers)).toEqual(["Preferred name"]);
    const p = profile(); p.workAuthorization.over18 = true; p.contact.preferredName = "Sammy";
    p.preferences = { willingToRelocate: false, heardAbout: "Company website", noticePeriod: "Two weeks", salaryExpectation: "100000", startDate: "February 1" };
    expect(Object.values(solve(qs, [], p).answers).map((a) => a.value)).toEqual(["Yes", "No", "Company website", "Two weeks", "100000", "February 1", "Sammy"]);
    expect(solve([f("Are you under 18?", yn)], [], p).answers).toEqual({});
  });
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
  it("answers clear US work questions, and asks Alex about any other wording", () => {
    const value = (label: string, p = profile()) => solve([f(label, yn)], [], p).answers[label]?.value;
    expect(value("Are you legally authorized to work in the United States?")).toBe("Yes");
    expect(value("Will you now or in the future require sponsorship for a visa?")).toBe("No");
    expect(value("Are you authorized to work in the U.S. without sponsorship?")).toBe("Yes");
    for (const q of ["Are you authorized to work in Canada?", "Are you authorized to work in the country of this job?", "Are you not authorized to work in the United States?", "I will not require sponsorship"]) expect(value(q), q).toBeUndefined();
    expect(value("Are you legally authorized to work in the United States?", { ...profile(), workAuthorization: { authorizedInUs: null, needsSponsorship: null, over18: null } })).toBeUndefined();
  });
  it("never sends personal or legal questions to Claude", () => {
    const qs = ["Gender", "Are you a protected veteran?", "Do you have a disability?", "What is your desired salary?", "Have you been convicted of a felony?", "I agree to the privacy policy", "Have you previously worked for Beta?", "Do you have a non-compete?"];
    for (const q of qs) expect(isSensitive(q), q).toBe(true);
    const r = solve(qs.map((q) => f(q)));
    expect(r.askClaude).toEqual([]); expect(r.askAlex).toHaveLength(qs.length);
    expect(solve(qs.map((q) => f(q, { required: false }))).askAlex).toEqual([]);
  });
  it("reuses an approved answer only where it fits, company first", () => {
    const lib = [{ question_key: "notice period", company: "", value: '"Two weeks"' }, { question_key: "notice period", company: "beta", value: '"One month"' }];
    expect(solve([f("Notice period?")], lib).answers["Notice period?"]!.value).toBe("One month");
    expect(solve([f("Notice period?", { type: "select", options: ["Now", "Later"] })], lib).askClaude).toHaveLength(1);
  });
  it("throws out answers without real evidence", () => {
    const base = { key: "k", canAnswer: true, kind: "fact" as const, values: ["Yes"], evidence: ["Led a move from SVN to Git"] }, facts = "Led a move from SVN to Git";
    expect(checkAnswer(f("Know Git?", yn), base, facts)).toMatchObject({ value: "Yes", source: "ai" });
    expect(checkAnswer(f("q", yn), { ...base, evidence: ["Ran a team of 40"] }, facts)).toBeNull();
    expect(checkAnswer(f("q", yn), { ...base, evidence: [] }, facts)).toBeNull();
    expect(checkAnswer(f("q", yn), { ...base, values: ["Maybe"] }, facts)).toBeNull();
    expect(checkAnswer(f("q", yn), { ...base, canAnswer: false }, facts)).toBeNull();
  });
  it("reads Greenhouse's published form", () => {
    expect(greenhouseFields([{ label: "Resume/CV", required: true, fields: [{ name: "resume", type: "input_file" }, { name: "resume_text", type: "textarea" }] }, { label: "Skills", required: null, fields: [{ name: "question_1[]", type: "multi_value_multi_select", values: [{ label: "C#" }] }] }]))
      .toEqual([{ key: "resume", label: "Resume/CV", type: "file", required: true, options: [] }, { key: "question_1", label: "Skills", type: "multiselect", required: false, options: ["C#"] }]);
  });
});

const form = (extra: unknown[] = []) => web({ "questions=true": { questions: [{ label: "First Name", required: true, fields: [{ name: "first_name", type: "input_text" }] }, { label: "Resume", required: true, fields: [{ name: "resume", type: "input_file" }] }, ...extra] } });
const WHY = { label: "Why Beta?", required: true, fields: [{ name: "q_why", type: "textarea" }] };
const SALARY = { label: "Desired salary", required: true, fields: [{ name: "q_pay", type: "input_text" }] };
const start = async (over = {}) => { const r = await queueApplication(env, await job(over), "agent"); if ("reason" in r) throw new Error(r.reason); return r.id; };

describe("preparing", () => {
  it("goes from form to Claude to Alex to approval, and remembers the answers", async () => {
    await ready(); form([WHY, SALARY]);
    const id = await start();
    await applyStep(env);
    expect(await status(id)).toBe("thinking");
    const wrong = await answerNext({ answers: [] });
    expect(wrong.problem).toContain("q_why");
    const { finish } = await import("../../src/thinking");
    expect(await finish(env, wrong.row.id, { answers: [{ key: "q_why", canAnswer: true, kind: "written", values: ["I build billing systems."], evidence: ["Built billing services in C#"] }, { key: "q_pay", canAnswer: true, kind: "fact", values: ["1"], evidence: ["Built billing services in C#"] }] })).toBeNull();
    expect(await status(id)).toBe("needs_input");
    const [q] = await actions("question");
    expect(q.title).toBe("Desired salary");
    expect((await call(`/actions/${q.id}/answer`, "POST", { value: "100000", scope: "always" })).status).toBe(200);
    await applyStep(env);
    expect(await status(id)).toBe("awaiting_approval");
    expect(await actions()).toHaveLength(1);
    expect((await call(`/applications/${id}/approve`, "POST", {})).status).toBe(200);
    expect(await status(id)).toBe("approved");
    // The fact is remembered. The prose is not.
    expect((await call("/profile")).body.answers.map((a: any) => a.question)).toEqual(["Desired salary"]);
  });
  it("skips approval only when every answer was approved before", async () => {
    await ready({ approval: "known_answers" }); form([SALARY]);
    const a = await start(); await applyStep(env);
    expect(await status(a)).toBe("needs_input");
    await remember(env, "Desired salary", "100000");
    const b = await start(); await prepare(env, (await env.DB.prepare("SELECT * FROM applications WHERE id = ?").bind(b).first<any>())!);
    expect(await status(b)).toBe("approved");
  });
  it.each([["LinkedIn", { kind: "alert", url: "https://www.linkedin.com/jobs/view/1" }, /LinkedIn does not allow bots/], ["SmartRecruiters", { kind: "smartrecruiters" }, /security check/], ["iCIMS", { kind: "alert", url: "https://careers-beta.icims.com/jobs/1/dev/job" }, /iCIMS does not allow bots/], ["an unknown site", { kind: "alert", url: "https://noticims.com/1" }, /can't fill in/]])("hands %s to Alex", async (_n, over, why) => {
    await ready(); const id = await start(over); await applyStep(env);
    expect(await status(id)).toBe("manual");
    expect((await actions("manual"))[0].detail).toMatch(why);
  });
  it("retries a failure with a pause, then gives up and says so", async () => {
    await ready(); web({ "questions=true": new Response("", { status: 500 }) });
    const id = await start();
    for (let i = 0; i < 3; i++) { await applyStep(env); await updateApp(env, id, { next_attempt_at: 0 }); }
    expect(await status(id)).toBe("failed");
    expect(await actions("error")).toHaveLength(1);
  });
  it("stops at the daily limit", async () => {
    await ready({ maxApplicationsPerDay: 2 }); form();
    const ids = [await start(), await start(), await start()];
    await applyStep(env); await applyStep(env);
    expect(await Promise.all(ids.map(status))).toEqual(["awaiting_approval", "awaiting_approval", "queued"]);
  });
});

describe("applying once", () => {
  it("refuses the same job, and the same title at the same company", async () => {
    await ready();
    const one = await job({ fingerprint: "beta|dev" }), repost = await job({ fingerprint: "beta|dev" });
    expect(await queueApplication(env, one, "agent")).toHaveProperty("id");
    expect(await queueApplication(env, one, "agent", true)).toHaveProperty("reason");
    expect(await queueApplication(env, repost, "agent")).toHaveProperty("reason");
    expect(await queueApplication(env, repost, "alex", true)).toHaveProperty("id");
  });
});

/** A stand-in browser page: just enough for the parts of the workflow around the form */
const page = (o: { after?: string; invalid?: boolean; posts?: boolean; crash?: boolean; buttons?: number } = {}) => {
  let pressed = 0, listener: any;
  const p: any = {
    pressed: () => pressed,
    evaluate: async (fn: any) => { const src = String(fn); if (src.includes("data-ja")) return []; if (src.includes("iframe")) return null; if (src.includes("invalid")) { if (o.crash) throw new Error("gone"); return { text: pressed ? o.after ?? "" : "", url: "https://x/apply", invalid: Boolean(pressed && o.invalid) }; } return "form"; },
    screenshot: async () => new Uint8Array([1]), url: () => "https://x/apply", waitForTimeout: async () => {}, on: (_: string, l: any) => (listener = l),
    getByRole: () => ({ last: () => ({ count: async () => o.buttons ?? 1, click: async () => { pressed++; if (o.posts) listener({ method: () => "POST", url: () => "https://x/submit" }); } }) }),
  };
  vi.spyOn(browser, "withPage").mockImplementation(async (_e, work) => work(p));
  vi.spyOn(browser, "open").mockResolvedValue(null);
  return p;
};
const row = (id: number) => env.DB.prepare("SELECT * FROM applications WHERE id = ?").bind(id).first<any>();
const approved = async () => { form(); const id = await start(); await applyStep(env); await call(`/applications/${id}/approve`, "POST", {}); return id; };

describe("sending", () => {
  beforeEach(() => ready({ submitMode: "live" }));
  it("without a yes from Alex, waits for past applications and checks them again", async () => {
    await ready({ submitMode: "live", approval: "known_answers" }); await remember(env, "Desired salary", "100000"); form([SALARY]);
    const p = page({ after: "Thank you for applying!", posts: true }), a = await start({ title: "Developer", fingerprint: "beta|developer" }), b = await start({ title: "Designer", fingerprint: "gamma|designer" });
    await env.DB.prepare("INSERT INTO thinking (kind, ref, input, status, created_at) VALUES ('import', 1, '{}', 'waiting', 1)").run();
    await applyStep(env); await applyStep(env);
    expect([await status(a), await status(b), p.pressed()]).toEqual(["approved", "approved", 0]);
    await addApplied(env, { company: "Beta", role: "Senior Developer", status: "submitted", at: 1, url: "", note: "" });
    await env.DB.prepare("UPDATE thinking SET status = 'done'").run(); await env.DB.prepare("UPDATE applications SET next_attempt_at = 0").run();
    await applyStep(env);
    expect([await status(a), await status(b), p.pressed()]).toEqual(["awaiting_approval", "submitted", 1]);
    expect((await actions("approval"))[0].title).toMatch(/^Applied already\?/);
    await call(`/applications/${a}/approve`, "POST", {}); await applyStep(env);
    expect([await status(a), p.pressed()]).toEqual(["submitted", 2]);
  });
  it("shows Alex the first Recruitee form, then sends the next ones without asking", async () => {
    await ready({ submitMode: "live", approval: "known_answers" });
    const p = page({ after: "Thank you for applying!", posts: true });
    vi.spyOn(browser, "readFields").mockResolvedValue({ fields: [{ key: "candidate.name", label: "Full name", type: "text", required: true, options: [], aliases: [], widget: "input" }] });
    const over = (n: string) => ({ kind: "recruitee", external_id: `beta/${n}`, url: `https://beta.recruitee.com/o/${n}`, title: n, fingerprint: `beta|${n}` });
    const a = await start(over("developer")); await applyStep(env); await applyStep(env);
    expect([await status(a), p.pressed()]).toEqual(["filled", 0]);
    await call(`/applications/${a}/send`, "POST", {}); await applyStep(env);
    expect([await status(a), p.pressed()]).toEqual(["submitted", 1]);
    const b = await start(over("designer")); await applyStep(env); await applyStep(env);
    expect([await status(b), p.pressed()]).toEqual(["submitted", 2]);
  });
  it("records a confirmed application", async () => {
    const p = page({ after: "Thank you for applying!", posts: true }), id = await approved();
    await applyStep(env);
    expect(await row(id)).toMatchObject({ status: "submitted" });
    expect(p.pressed()).toBe(1);
    expect(await actions()).toEqual([]);
  });
  it("in test mode never presses submit until Alex says so for that application", async () => {
    await env.DB.prepare("DELETE FROM settings").run();
    const p = page({ after: "Application submitted" }), id = await approved();
    await applyStep(env);
    expect(await status(id)).toBe("filled"); expect(p.pressed()).toBe(0);
    await call(`/applications/${id}/send`, "POST", {});
    await applyStep(env);
    expect(await status(id)).toBe("submitted"); expect(p.pressed()).toBe(1);
  });
  it("never presses twice when nothing confirmed the first press", async () => {
    const p = page({ after: "Loading", posts: true }), id = await approved();
    await applyStep(env);
    expect(await status(id)).toBe("unverified");
    expect((await call(`/applications/${id}/retry`, "POST", {})).status).toBe(400);
    // Even if the status were somehow reset
    await env.DB.prepare("UPDATE applications SET status = 'approved' WHERE id = ?").bind(id).run();
    await submit(env, await row(id));
    expect(p.pressed()).toBe(1); expect(await status(id)).toBe("unverified");
  });
  it("knows nothing was sent when the form itself refuses", async () => {
    page({ invalid: true }); const id = await approved(); await applyStep(env);
    expect(await row(id)).toMatchObject({ status: "manual", submit_intent_at: null });
  });
  it("treats a refusal after data left the browser as unknown", async () => {
    page({ invalid: true, posts: true }); const id = await approved(); await applyStep(env);
    expect(await status(id)).toBe("unverified");
  });
  it("two runs at once send one application", async () => {
    const p = page({ after: "Thank you for applying" }), id = await approved(), r = await row(id);
    await Promise.all([submit(env, r), submit(env, r)]);
    expect(p.pressed()).toBe(1);
  });
  it("stops at a CAPTCHA and hands over", async () => {
    const p = page(); vi.spyOn(browser, "open").mockResolvedValue({ kind: "captcha", message: "The site shows a CAPTCHA" });
    const id = await approved(); await applyStep(env);
    expect(await status(id)).toBe("manual"); expect(p.pressed()).toBe(0);
    expect((await actions("manual"))[0].detail).toContain("CAPTCHA");
  });
  it("holds approved applications at the daily limit", async () => {
    const p = page({ after: "Thank you for applying" }), id = await approved();
    await call("/settings", "PUT", { ...(await call("/settings")).body.settings, maxApplicationsPerDay: 0 });
    await applyStep(env);
    expect(await status(id)).toBe("approved"); expect(p.pressed()).toBe(0);
  });
  it("recovers from a crash without risking a second application", async () => {
    form();
    const a = await start(), b = await start();
    await applyStep(env);
    for (const id of [a, b]) await call(`/applications/${id}/approve`, "POST", {});
    for (const id of [a, b]) await moveApp(env, id, "approved", "submitting");
    await env.DB.prepare("UPDATE applications SET updated_at = 0").run();
    await env.DB.prepare("UPDATE applications SET submit_intent_at = 1 WHERE id = ?").bind(b).run();
    await recover(env);
    expect([await status(a), await status(b)]).toEqual(["approved", "unverified"]);
  });
  it("can't be sent without approval", async () => {
    const p = page(); form(); const id = await start();
    await env.DB.prepare("UPDATE applications SET status = 'approved' WHERE id = ?").bind(id).run();
    await submit(env, await row(id));
    expect(p.pressed()).toBe(0);
  });
});
