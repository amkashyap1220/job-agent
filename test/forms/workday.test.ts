import { readFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { pressSubmit } from "../../src/forms";
import type { Answers, Field, Profile } from "../../src/schema";
import { resolve } from "../../src/answers";
import { parseDate, place, walk, workdaySubmit } from "../../src/workday";

// Only the Worker can load these, and nothing here uses them
vi.mock("@cloudflare/playwright", () => ({}));
vi.mock("cloudflare:workers", () => ({}));

let browser: Browser, page: Page & any;
const resume = { name: "resume.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") };
const profile: Profile = {
  contact: { firstName: "Sam", middleName: "", lastName: "Rivera", preferredName: "", email: "sam@example.com", phone: "312-555-0100", address1: "100 Example St", address2: "", city: "Chicago", state: "IL", zip: "60601", country: "United States", linkedin: "", github: "", website: "" },
  summary: "", skills: [], projects: [], certifications: [],
  employment: [{ company: "Acme", title: "Developer", location: "Chicago", start: "Mar 2022", end: "Present", highlights: [] }, { company: "Older", title: "Intern", location: "", start: "06/2020", end: "2021", highlights: [] }],
  education: [{ school: "Example State University", degree: "Bachelor's Degree", field: "", start: "", end: "", details: "" }],
  workAuthorization: { authorizedInUs: true, needsSponsorship: false, over18: true },
  preferences: { salaryExpectation: "", startDate: "", noticePeriod: "", heardAbout: "LinkedIn", willingToRelocate: null },
};
async function show(start: object = {}) {
  const html = readFileSync(new URL("../fixtures/workday.html", import.meta.url), "utf8");
  await page.unrouteAll();
  await page.route("**/*", (r: any) => r.fulfill({ contentType: "text/html; charset=utf-8", body: html }));
  await page.addInitScript((s: object) => { (window as any).START = s; }, start);
  await page.goto("https://acme.wd5.myworkdayjobs.com/Ext/job/A/B_1/apply/applyManually");
}
/** Plays the part of src/workflow.ts */
function guide(given: Record<string, string> = {}) {
  const answers: Answers = {}, form = new Map<string, Field>();
  const library = Object.entries(given).map(([q, v]) => ({ question_key: q, company: "", value: JSON.stringify(v) }));
  return { answers, profile, resume, today: "12/23/2026",
    decide: (fields: Field[]) => { fields.forEach((f) => form.set(f.key, f)); const known = resolve([...form.values()], answers, profile, library, "Beta").answers; for (const f of fields) if (known[f.key]) answers[f.key] = known[f.key]!; return known; },
    suggest: (k: string, value: string) => { answers[k] ??= { value, source: "profile", kind: "fact" }; } };
}
const needed = (w: { fields: Field[] }, a: Answers) => w.fields.filter((f) => f.required && !a[f.key]).map((f) => f.label);
const state = () => page.evaluate(() => (window as any).S);

beforeAll(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] }); });
afterAll(() => browser?.close());
beforeEach(async () => { await page?.close(); page = await browser.newPage(); page.setDefaultTimeout(5000); });

const ALL = { "have you previously worked for beta": "No", "phone device type": "Mobile", "how many years have you used c#": "4", "i agree to the terms and conditions": "Yes", "to intern at older month year for example 03 2022": "12/2021" };

it("stops at the first page with something only Alex knows, and lists the choices", async () => {
  await show(); const g = guide(), w = await walk(page, g);
  expect(w).toMatchObject({ at: "open", refused: [] });
  expect(needed(w, g.answers)).toEqual(["Have you previously worked for Beta?", "Phone Device Type"]);
  expect(w.fields.find((f) => f.label === "Phone Device Type")!.options).toEqual(["Home", "Mobile"]);
  expect((await state()).values).toMatchObject({ source: "LinkedIn", country: "United States of America", state: "Illinois", addressLine1: "100 Example St", postalCode: "60601" });
  expect((await state()).clicks).toBe(0);
});

it("asks for a month the resume doesn't give, instead of making one up", async () => {
  await show(); const g = guide({ ...ALL, "to intern at older month year for example 03 2022": "" }), w = await walk(page, g);
  expect(w.at).toBe("open");
  expect(w.fields.filter((f) => w.refused.includes(f.key)).map((f) => f.label)).toEqual(["To: Intern at Older (month, year, for example 03/2022)"]);
});

it("goes through every page, then waits. Submit is pressed once, and only when told to.", async () => {
  await show({ start: "adventureButton" }); const g = guide(ALL);
  let w = await walk(page, g);
  // The month Alex adds is kept under the question's own key
  g.answers[w.refused[0]!] = { value: "12/2021", source: "user", kind: "fact" };
  w = await walk(page, g);
  expect([w.at, w.refused, needed(w, g.answers)]).toEqual(["review", [], []]);
  const s = await state();
  expect(s).toMatchObject({ sent: 0, file: "resume.pdf", rows: { "Work Experience": 2, Education: 1 } });
  expect(s.values).toMatchObject({ "W-1--jobTitle": "Developer", "W-1--current": true, "W-1--startDate.Month": "03", "W-1--startDate.Year": "2022", "W-2--company": "Older", "W-2--endDate.Month": "12", "W-2--endDate.Year": "2021", "E-1--school": "Example State University", "E-1--degree": "Bachelor's Degree", q1: "Yes", q2: "No", q3: "4", terms: true, "signed.Day": "23" });
  expect(s.values.gender).toBeUndefined();
  expect(await workdaySubmit(page).count()).toBe(1);
  expect((await pressSubmit(page, workdaySubmit(page))).result).toBe("sent");
  expect((await state()).sent).toBe(1);
});

it("continues a form Workday saved earlier without adding rows again", async () => {
  await show(); const g = guide(ALL), w = await walk(page, g);
  g.answers[w.refused[0]!] = { value: "12/2021", source: "user", kind: "fact" };
  const saved = await state();
  page = await browser.newPage(); page.setDefaultTimeout(5000);
  await show({ ...saved, step: 0 });
  expect((await walk(page, g)).at).toBe("review");
  expect((await state()).rows).toEqual({ "Work Experience": 2, Education: 1 });
});

it("never touches the account page", async () => {
  await show({ signed: false });
  expect((await walk(page, guide(ALL))).at).toBe("signed_out");
  expect((await state()).clicks).toBe(0);
  expect(await page.evaluate(() => [...document.querySelectorAll("input")].map((i) => i.value))).toEqual(["", "", "", ""]);
});
it("says so when Workday already has an application", async () => { await show({ already: true }); expect((await walk(page, guide())).at).toBe("applied"); expect(await place(page)).toBe("applied"); });
it("passes on what Workday did not accept", async () => { await show({ refuse: 0 }); expect(await walk(page, guide(ALL))).toMatchObject({ at: "stopped", message: "Workday did not accept a page: Error: Postal Code is not valid" }); });

it("reads dates without adding what isn't there", () => {
  expect(["Mar 2022", "March 2022", "03/2022", "2022-03", "3/15/2022", "2022", "soon"].map(parseDate)).toEqual([{ Month: 3, Year: 2022 }, { Month: 3, Year: 2022 }, { Month: 3, Year: 2022 }, { Month: 3, Year: 2022 }, { Month: 3, Day: 15, Year: 2022 }, { Year: 2022 }, {}]);
});
