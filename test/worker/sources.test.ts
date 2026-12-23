import { describe, expect, it } from "vitest";
import { addLead, discover, queueScoring } from "../../src/discovery";
import { getProfile } from "../../src/db";
import { ruledOut, scoreOf, titleMatches } from "../../src/matching";
import { Settings } from "../../src/schema";
import { parseBoardUrl, robotsAllow, SOURCES, yearlyPay } from "../../src/sources";
import { fingerprint, htmlToText, quoted, startOfDay } from "../../src/util";
import { answerNext, call, env, job, ready, web } from "./help";

const S = (o: Partial<Settings>) => Settings.parse(o);

describe("addresses", () => {
  it.each([
    ["https://boards.greenhouse.io/acme/jobs/123?gh_src=x", { kind: "greenhouse", token: "acme", jobId: "123" }],
    ["https://job-boards.greenhouse.io/acme", { kind: "greenhouse", token: "acme" }],
    ["https://boards.greenhouse.io/embed/job_app?for=acme&token=9", { kind: "greenhouse", token: "acme", jobId: "9" }],
    ["https://jobs.lever.co/acme/ab-12/apply", { kind: "lever", token: "acme", jobId: "ab-12" }],
    ["https://jobs.ashbyhq.com/acme/ab-12", { kind: "ashby", token: "acme", jobId: "ab-12" }],
    ["https://acme.wd5.myworkdayjobs.com/en-US/External/job/Chicago/Dev_R1", { kind: "workday", token: "acme.wd5/External", jobId: "job/Chicago/Dev_R1" }],
    ["https://www.linkedin.com/jobs/view/1", null], ["https://jobs.lever.co.evil.com/acme", null], ["javascript:alert(1)", null], ["https://jobs.lever.co/..%2f..", null],
  ])("%s", (url, want) => expect(parseBoardUrl(url)).toEqual(want));
});

it("follows robots.txt: the longest rule wins", () => {
  const txt = "User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /wday/\nAllow: /wday/cxs/acme/*/jobs\nDisallow: /private$";
  expect(robotsAllow(txt, "/wday/other")).toBe(false);
  expect(robotsAllow(txt, "/wday/cxs/acme/Ext/jobs")).toBe(true);
  expect(robotsAllow(txt, "/private")).toBe(false);
  expect(robotsAllow(txt, "/private/x")).toBe(true);
  expect(robotsAllow("User-agent: *\nDisallow:", "/x")).toBe(true);
});

it("never reads Workday when robots.txt forbids it or can't be read", async () => {
  web({ "/robots.txt": new Response("User-agent: *\nDisallow: /wday"), "/jobs": { total: 0, jobPostings: [] } });
  await expect(SOURCES.workday.list("one.wd5/Ext", S({ titles: ["dev"] }))).rejects.toThrow(/robots/);
  web({ "/robots.txt": new Response("", { status: 500 }), "/jobs": { total: 0, jobPostings: [] } });
  await expect(SOURCES.workday.list("two.wd5/Ext", S({ titles: ["dev"] }))).rejects.toThrow(/robots/);
});

it("leaves unclear pay unknown", () => {
  expect(yearlyPay(90000, 120000, "per-year-salary")).toEqual({ salaryMin: 90000, salaryMax: 120000 });
  expect(yearlyPay(45, 60, "per-hour-wage")).toEqual({ salaryMin: null, salaryMax: null });
  expect(yearlyPay(90000, 120000, "1 YEAR", "EUR")).toEqual({ salaryMin: null, salaryMax: null });
});

describe("rules", () => {
  const j = { company: "Beta", title: "Senior Software Engineer", location: "Austin, TX", remote: null, salary_max: null };
  it("matches whole words of a title", () => {
    expect(titleMatches("Senior Software Engineer, Payments", S({ titles: ["software engineer"] }))).toBe(true);
    expect(titleMatches("Engineering Manager", S({ titles: ["engineer"] }))).toBe(false);
  });
  it("rules out only on known facts", () => {
    expect(ruledOut(j, S({ locations: ["Chicago"] }))).toBe("Outside your locations");
    expect(ruledOut({ ...j, location: "" }, S({ locations: ["Chicago"] }))).toBeNull();
    expect(ruledOut({ ...j, location: "Remote, US" }, S({ locations: ["Chicago"] }))).toBeNull();
    expect(ruledOut({ ...j, remote: 0 }, S({ remote: "remote_only" }))).toBe("Not remote");
    expect(ruledOut({ ...j, location: "Chicago", salary_max: 80000 }, S({ locations: ["Chicago"], salaryMin: 90000 }))).toMatch(/Pay/);
    expect(ruledOut({ ...j, location: "Chicago" }, S({ locations: ["Chicago"], salaryMin: 90000 }))).toBeNull();
    expect(ruledOut(j, S({ excludeCompanies: ["BETA"] }))).toMatch(/exclude/);
  });
});

it("doesn't take Claude's word for a met requirement without a real quote", () => {
  const r = { importance: "must" as const, met: "yes" as const };
  const { score, requirements } = scoreOf([{ ...r, requirement: "C#", evidence: "Built billing services in C#" }, { ...r, requirement: "Kubernetes", evidence: "Ran Kubernetes for years" }], "Built billing services in C# and SQL");
  expect(requirements.map((x) => x.met)).toEqual(["yes", "partial"]);
  expect(score).toBe(75);
});

it("compares text sensibly", () => {
  expect(quoted("built  Billing services", "I built billing services.")).toBe(true);
  expect(quoted("Java", "JavaScript")).toBe(false);
  expect(quoted("", "anything")).toBe(false);
  expect(fingerprint("Acme, Inc.", "Developer ")).toBe(fingerprint("ACME", "developer"));
  expect(htmlToText("<p>A &amp; B</p><ul><li>one</li></ul><script>x()</script>")).toBe("A & B\n\n- one");
  // 11 PM on Dec 22 in Chicago is already Dec 23 in UTC
  expect(new Date(startOfDay("America/Chicago", Date.UTC(2026, 11, 23, 5))).toISOString()).toBe("2026-12-22T06:00:00.000Z");
});

const board = (jobs: { id: number; title: string; loc?: string }[]) => ({ "boards-api.greenhouse.io/v1/boards/beta/jobs": { jobs: jobs.map((j) => ({ id: j.id, title: j.title, absolute_url: `https://job-boards.greenhouse.io/beta/jobs/${j.id}`, location: { name: j.loc ?? "Chicago" }, content: "&lt;p&gt;Needs C#&lt;/p&gt;" })) } });

describe("discovery", () => {
  it("finds, filters, scores and recommends, and never adds a job twice", async () => {
    await ready();
    web(board([{ id: 1, title: "Developer" }, { id: 2, title: "Developer II", loc: "Berlin" }, { id: 3, title: "Chef" }]));
    expect((await call("/sources", "POST", { url: "https://job-boards.greenhouse.io/beta" })).status).toBe(200);
    expect(await discover(env)).toContain("found 2 new jobs");
    expect(await discover(env)).toContain("found 0 new jobs");
    expect(await queueScoring(env)).toBe(1);
    const { row, problem } = await answerNext({ summary: "Good", concerns: [], preferenceConflicts: [], requirements: [{ requirement: "C#", importance: "must", met: "yes", evidence: "Built billing services in C#" }] });
    expect(problem).toBeNull();
    expect(row.input).not.toContain("312-555-0100");
    const jobs = (await call("/jobs")).body;
    expect(jobs.map((j: any) => [j.title, j.status, j.score])).toEqual([["Developer", "recommended", 100], ["Developer II", "filtered", null]]);
    // Gone from the site, so closed; a site that suddenly lists nothing changes nothing
    web(board([])); await discover(env);
    expect((await call("/jobs")).body).toHaveLength(2);
    web(board([{ id: 9, title: "Chef" }])); await discover(env);
    expect((await call("/jobs")).body.map((j: any) => j.title)).toEqual(["Developer II"]);
  });
  it("one broken site doesn't stop the others", async () => {
    await ready();
    await env.DB.prepare("INSERT INTO sources (kind, token, company, created_at) VALUES ('lever', 'broken', 'Broken', 1), ('greenhouse', 'beta', 'Beta', 1)").run();
    web({ ...board([{ id: 1, title: "Developer" }]), "api.lever.co": new Response("", { status: 500 }) });
    expect(await discover(env)).toBe("Read 1 of 2 career sites, found 1 new jobs");
  });
  it("keeps to the daily scoring limit", async () => {
    await ready({ maxScoredPerDay: 2 });
    for (let i = 0; i < 3; i++) await job({ status: "new" });
    expect(await queueScoring(env)).toBe(2);
    expect(await queueScoring(env)).toBe(0);
  });
  it("waits for a confirmed profile", async () => {
    await ready(); await job({ status: "new" });
    await env.DB.prepare("UPDATE profile SET confirmed_at = NULL").run();
    expect((await getProfile(env))!.confirmed).toBe(false);
    expect(await queueScoring(env)).toBe(0);
  });
  it("keeps LinkedIn alerts as links to open by hand, without visiting LinkedIn", async () => {
    await ready();
    expect(await addLead(env, { title: "Developer", company: "Gamma", location: "Chicago", url: "https://www.linkedin.com/comm/jobs/view/42?trk=secret" })).toBe(true);
    expect(await addLead(env, { title: "Developer", company: "Gamma Inc", location: "Chicago", url: "https://www.linkedin.com/jobs/view/43" })).toBe(false);
    const [j] = (await call("/jobs")).body;
    expect(j).toMatchObject({ url: "https://www.linkedin.com/jobs/view/42", status: "needs_description" });
  });
  it("rejects boards Claude made up", async () => {
    await ready();
    const { think } = await import("../../src/queue");
    await think(env, "boards", "d", { titles: [], locations: [], sites: [] });
    web({ ...board([{ id: 1, title: "Developer" }]), "boards/fake/": new Response("", { status: 404 }) });
    await answerNext({ urls: ["https://job-boards.greenhouse.io/beta/jobs/1", "https://job-boards.greenhouse.io/fake", "https://evil.example.com"] });
    expect((await call("/sources")).body.map((s: any) => s.token)).toEqual(["beta"]);
  });
});
