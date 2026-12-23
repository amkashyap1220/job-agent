import { readFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fill, findBlocker, pressSubmit, readForm, showForm } from "../../src/forms";
import type { Answers } from "../../src/schema";

let browser: Browser, page: Page & any;
const resume = { name: "resume.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") };
const answers = (o: Record<string, string | string[]>): Answers => Object.fromEntries(Object.entries(o).map(([k, value]) => [k, { value, source: "user", kind: "fact" }]));
const show = (name: string) => serve(readFileSync(new URL(`../fixtures/${name}.html`, import.meta.url), "utf8"));
async function serve(html: string, status = 200) {
  await page.unrouteAll();
  await page.route("**/*", (r: any) => (r.request().url().endsWith("/thanks") ? r.fulfill({ contentType: "text/html", body: "<h1>Application submitted!</h1>" }) : r.request().resourceType() === "document" ? r.fulfill({ status, contentType: "text/html; charset=utf-8", body: html }) : r.fulfill({ body: "<p>box</p>", contentType: "text/html" })));
  return page.goto("https://jobs.example/apply");
}
beforeAll(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] }); });
afterAll(() => browser?.close());
beforeEach(async () => { await page?.close(); page = await browser.newPage(); page.setDefaultTimeout(5000); });

describe("Greenhouse-shaped form", () => {
  const all = { first_name: "Sam", phone: "312-555-0100", resume: "resume", question_1: "Yes", "candidate-location": "Chicago, IL", question_2: "Because." };
  it("reads the questions", async () => {
    await show("greenhouse");
    expect((await readForm(page)).map((f) => [f.key, f.label, f.type, f.required, f.widget])).toEqual([
      ["first_name", "First Name", "text", true, "input"], ["phone", "Phone", "text", false, "input"], ["resume", "Resume/CV", "file", true, "file"],
      ["question_1", "Are you authorized to work in the United States?", "select", true, "combobox"], ["candidate-location", "Location (City)", "select", true, "combobox"], ["question_2", "Why Beta?", "textarea", true, "input"],
    ]);
  });
  it("notices a question that appears partway, then sends once it is answered", async () => {
    await show("greenhouse");
    const first = await fill(page, [], answers(all), resume);
    expect(first.problems).toEqual([]);
    expect(first.missing.map((m) => m.label)).toEqual(["When can you start?"]);
    await show("greenhouse");
    expect(await fill(page, [], answers({ ...all, question_3: "May" }), resume)).toEqual({ missing: [], problems: [] });
    expect((await pressSubmit(page)).result).toBe("sent");
    expect(await page.evaluate(() => (window as any).sent)).toEqual({ picked: { question_1: "Yes", "candidate-location": "Chicago, Illinois, United States" }, name: "Sam", phone: "312-555-0100", file: "resume.pdf", why: "Because.", start: "May" });
  });
  it("reports an option that isn't offered instead of picking another", async () => {
    await show("greenhouse");
    expect((await fill(page, [], answers({ ...all, question_1: "Perhaps" }), resume)).problems.map((p) => p.message)).toEqual(["The option is not in the list"]);
  });
  it("sees when the form refuses to send", async () => {
    await show("greenhouse");
    expect(await pressSubmit(page)).toEqual({ result: "not_sent", posted: false });
  });
});

it("Lever-shaped form: reads, fills and sends", async () => {
  await show("lever");
  const fields = await readForm(page);
  expect(fields.map((f) => [f.key, f.label, f.type, f.required, f.options])).toEqual([
    ["resume", "Resume/CV", "file", true, []], ["name", "Full name", "text", true, []], ["urls[LinkedIn]", "LinkedIn URL", "text", false, []],
    ["cards[a][field0]", "Do you know C#?", "select", true, ["Yes", "No"]], ["cards[a][field1]", "Which do you use?", "multiselect", false, ["C#", "Go", "SQL"]],
    ["pronouns", "Pronouns", "select", false, ["He/him", "She/her"]], ["consent[store]", "Beta may contact me about future jobs", "checkbox", false, []],
  ]);
  expect(await fill(page, fields, answers({ resume: "resume", name: "Sam Rivera", "cards[a][field0]": "Yes", "cards[a][field1]": ["C#", "SQL"] }), resume)).toEqual({ missing: [], problems: [] });
  expect(await page.evaluate(() => [...new FormData(document.querySelector("form")!)].filter(([k]) => k !== "resume"))).toEqual([["name", "Sam Rivera"], ["urls[LinkedIn]", ""], ["cards[a][field0]", "Yes"], ["cards[a][field1]", "C#"], ["cards[a][field1]", "SQL"], ["pronouns", ""]]);
  expect(await pressSubmit(page)).toEqual({ result: "sent", posted: true });
});

it("Ashby-shaped form: yes/no buttons and no form element", async () => {
  await show("ashby");
  expect((await readForm(page)).map((f) => [f.key, f.label, f.widget, f.required])).toEqual([["_systemfield_name", "Name", "input", true], ["_systemfield_resume", "Resume", "file", true], ["q9", "Can you work in our Chicago office?", "buttons", true]]);
  expect(await fill(page, [], answers({ _systemfield_name: "Sam", _systemfield_resume: "resume", q9: "No" }), resume)).toEqual({ missing: [], problems: [] });
  expect((await pressSubmit(page)).result).toBe("sent");
  expect(await page.evaluate(() => (window as any).sent)).toEqual({ name: "Sam", file: "resume.pdf", yes: "No" });
});

it("Recruitee-shaped form: opens the tab, leaves the spam trap alone and sends", async () => {
  await show("recruitee");
  await showForm(page);
  const fields = await readForm(page);
  expect(fields.map((f) => [f.key, f.label, f.type, f.required])).toEqual([
    ["candidate.name", "Full name", "text", true], ["candidate.email", "Email address", "text", true], ["candidate.phone", "Phone number", "text", true], ["candidate.cv", "CV or resume", "file", true],
    ["candidate.openQuestionAnswers.0.flag", "Do you need a visa?", "select", true], ["candidate.openQuestionAnswers.1.content", "Why Beta?", "textarea", false],
  ]);
  expect(await fill(page, fields, answers({ "candidate.name": "Sam Rivera", "candidate.email": "sam@example.com", "candidate.phone": "312-555-0100", "candidate.cv": "resume", "candidate.openQuestionAnswers.0.flag": "No" }), resume)).toEqual({ missing: [], problems: [] });
  expect((await pressSubmit(page)).result).toBe("sent");
  expect(await page.evaluate(() => (window as any).sent)).toEqual({ "candidate.name": "Sam Rivera", "candidate.email": "sam@example.com", "candidate.phone": "312-555-0100", "candidate.cv": "resume.pdf", "candidate.openQuestionAnswers.0.flag": "false", "candidate.openQuestionAnswers.1.content": "", website: "" });
});

it("finds the state in a list that spells it out", async () => {
  await page.setContent(`<form><label for="st">State</label><input id="st" role="combobox"><label for="c">Country</label><select id="c"><option value="">Choose</option><option>Canada</option><option>United States of America</option></select></form>
    <script>st.oninput = () => { document.querySelector("[role=listbox]")?.remove(); const box = document.createElement("div"); box.setAttribute("role", "listbox");
      for (const o of ["Tennessee", "Texas", "Utah"].filter((x) => x.toLowerCase().startsWith(st.value.toLowerCase()))) { const d = document.createElement("div"); d.setAttribute("role", "option"); d.textContent = o; d.onclick = () => { window.picked = o; box.remove(); }; box.append(d); } st.after(box); };</script>`);
  expect(await fill(page, [], answers({ st: "TX", c: "United States" }), resume)).toEqual({ missing: [], problems: [] });
  expect(await page.evaluate(() => [(window as any).picked, (document.getElementById("c") as HTMLSelectElement).value])).toEqual(["Texas", "United States of America"]);
});

describe("stops for a person", () => {
  it.each([
    ["a CAPTCHA box", '<form><iframe src="https://www.google.com/recaptcha/api2/anchor" width="304" height="78"></iframe></form>', "captcha"],
    ["an image challenge", '<iframe src="https://newassets.hcaptcha.com/captcha/v1/x" width="400" height="600"></iframe>', "captcha"],
    ["a sign-in form", '<form><input name="u"><input type="password"></form>', "login"],
    ["a security check", "<title>Just a moment...</title>", "blocked"],
  ])("%s", async (_n, html, kind) => { await serve(html); expect((await findBlocker(page))?.kind).toBe(kind); });
  it("but not for an ordinary form, or a background check with nothing to tick", async () => {
    await show("greenhouse"); expect(await findBlocker(page)).toBeNull();
    await serve('<div class="grecaptcha-badge"><iframe src="https://www.google.com/recaptcha/api2/anchor?size=invisible" width="256" height="60"></iframe></div>');
    expect(await findBlocker(page)).toBeNull();
  });
  it("and when the site refuses the visit", async () => { const r = await serve("no", 403); expect((await findBlocker(page, r!.status()))?.kind).toBe("blocked"); });
});
