/**
 * Workday's application form: several pages, saved by Workday after each one.
 * Nothing here knows about the database, creates accounts, or presses the
 * final submit button. Controls are found by their labels first, because
 * employers use different versions of the form.
 */
import type { Page } from "@cloudflare/playwright";
import { findBlocker, type FileUpload } from "./forms";
import type { Answers, Field, FieldType, Profile } from "./schema";
import { norm, samePlace } from "./util";

type Widget = "text" | "listbox" | "prompt" | "date" | "radio" | "checks" | "file";
interface Control { key: string; label: string; type: FieldType; required: boolean; options: string[]; widget: Widget; current: string[]; parts: string[]; row: { kind: "work" | "education"; n: number } | null }

/** Reads the fields of the page that is showing and marks each with data-wd */
async function readStep(page: Page): Promise<{ step: string; controls: Control[] }> {
  return page.evaluate(() => {
    const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
    const visible = (el: Element) => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
    const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    const starred = (s: string) => /\*\s*$|\(required\)\s*$/i.test(s), bare = (s: string) => clean(s.replace(/\*\s*$|\(required\)\s*$/i, ""));
    const texts = (els: Iterable<Element>) => Array.from(els).map((e) => clean(e.textContent)).filter(Boolean);
    const active = document.querySelector("[data-automation-id=progressBarActiveStep]");
    const headings = Array.from(document.querySelectorAll("main h2, h2")).filter(visible);
    const step = clean(active?.querySelector("label:last-of-type")?.textContent) || clean(headings[0]?.textContent) || clean(active?.textContent) || "form";
    const rowOf = (el: Element) => {
      for (let g = el.closest("[role=group]"); g; g = g.parentElement?.closest("[role=group]") ?? null) {
        const id = g.getAttribute("aria-labelledby"), name = clean((id && document.getElementById(id)?.textContent) || g.getAttribute("aria-label"));
        const m = name.match(/^(work experience|education) (\d+)$/i);
        if (m) return { kind: (/^work/i.test(m[1]!) ? "work" : "education") as "work" | "education", n: Number(m[2]) };
      }
      return null;
    };
    const controls: Control[] = [], keys = new Set<string>();
    const add = (el: Element, id: string, c: Omit<Control, "key" | "row">) => {
      const row = rowOf(el);
      let key = `${slug(step)}/${row ? `${row.kind}${row.n}/` : ""}${id || slug(c.label)}`.slice(0, 160);
      while (keys.has(key)) key += "_";
      keys.add(key);
      el.setAttribute("data-wd", String(controls.length));
      controls.push({ key, row, ...c });
    };
    document.querySelectorAll("[data-wd]").forEach((e) => e.removeAttribute("data-wd"));
    for (const box of Array.from(document.querySelectorAll("[data-automation-id^=formField]"))) {
      if (box.querySelector("[data-automation-id^=formField]") || !visible(box)) continue;
      const id = (box.getAttribute("data-automation-id") ?? "").replace(/^formField-?/, "");
      const inner = Array.from(box.querySelectorAll<HTMLInputElement>("input, textarea, button[aria-haspopup=listbox]")).filter((e) => e.getAttribute("type") !== "hidden");
      const title = clean(box.querySelector("legend")?.textContent) || clean(box.querySelector("label")?.textContent) || clean(inner[0]?.getAttribute("aria-label"));
      const base = { label: bare(title), required: starred(title) || inner.some((e) => e.required || e.getAttribute("aria-required") === "true"), options: [] as string[], parts: [] as string[] };
      const parts = ["Month", "Day", "Year"].filter((p) => box.querySelector(`[data-automation-id*=dateSection${p}] input, input[data-automation-id*=dateSection${p}]`));
      if (parts.length) {
        const got = parts.map((p) => box.querySelector<HTMLInputElement>(`[data-automation-id*=dateSection${p}] input, input[data-automation-id*=dateSection${p}]`)!.value.replace(/\D/g, ""));
        add(box, id, { ...base, type: "text", widget: "date", parts, current: got.every(Boolean) ? [got.map(Number).join("/")] : [] });
      } else if (box.querySelector("[data-automation-id=multiSelectContainer], [data-uxi-widget-type=selectinput]")) {
        add(box, id, { ...base, type: "select", widget: "prompt", current: texts(box.querySelectorAll("[data-automation-id=selectedItem]")) });
      } else if (box.querySelector("button[aria-haspopup=listbox]")) {
        const now = clean(box.querySelector("button[aria-haspopup=listbox]")!.textContent);
        add(box, id, { ...base, type: "select", widget: "listbox", current: !now || /^select( one)?$/i.test(now) ? [] : [now] });
      } else if (inner.some((e) => e.type === "radio" || e.type === "checkbox")) {
        const all = inner.filter((e) => e.type === "radio" || e.type === "checkbox"), names = all.map((e) => bare(clean(e.labels?.[0]?.textContent) || clean(e.getAttribute("aria-label"))));
        const one = all.length === 1 && all[0]!.type === "checkbox";
        add(box, id, { ...base, label: one ? names[0] || base.label : base.label, required: base.required || (one && starred(clean(all[0]!.labels?.[0]?.textContent))), type: all[0]!.type === "radio" ? "select" : one ? "checkbox" : "multiselect", widget: all[0]!.type === "radio" ? "radio" : "checks", options: one ? [] : names, current: all.flatMap((e, i) => (e.checked ? [one ? "Yes" : names[i]!] : [])) });
      } else if (inner.length) {
        const input = inner.find((e) => e.tagName !== "BUTTON");
        // A field Workday has locked is already as it should be
        if (!input || input.disabled || input.readOnly) continue;
        add(box, id, { ...base, type: input.tagName === "TEXTAREA" ? "textarea" : "text", widget: "text", current: input.value ? [input.value] : [] });
      }
    }
    for (const input of Array.from(document.querySelectorAll<HTMLInputElement>("input[type=file]"))) {
      const near = input.closest("[role=group], section, [data-automation-id*=ttachment], [data-automation-id*=esume]") ?? input.parentElement!.parentElement ?? input.parentElement!;
      const g = near.getAttribute("aria-labelledby"), title = clean((g && document.getElementById(g)?.textContent) || near.querySelector("h3, h4, legend, label")?.textContent);
      add(input, "", { label: /resume|\bcv\b/i.test(`${title} ${near.textContent}`) ? "Resume" : bare(title) || "File", type: "file", required: starred(title), options: [], parts: [], widget: "file", current: texts(near.querySelectorAll("[data-automation-id*=file-upload-item-name], [data-automation-id=file-upload-successful]")) });
    }
    return { step, controls };
  });
}

const footer = (page: Page) => page.locator("button[data-automation-id=pageFooterNextButton], button[data-automation-id=bottom-navigation-next-button]").filter({ visible: true }).last();
export const workdaySubmit = (page: Page) => footer(page).filter({ hasText: /^\s*submit\s*$/i });

export type Place = "signed_out" | "applied" | "review" | "step" | "start" | "unknown";
/** What the page that is showing is */
export async function place(page: Page): Promise<Place> {
  return page.evaluate(() => {
    const visible = (el: Element | null) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const any = (s: string) => Array.from(document.querySelectorAll(s)).some(visible), text = document.body.innerText;
    if (any("input[type=password], [data-automation-id=signInContent], [data-automation-id=SignInWithEmailButton]")) return "signed_out";
    if (/you('ve| have) already applied|already submitted an application/i.test(text)) return "applied";
    const next = Array.from(document.querySelectorAll("button[data-automation-id=pageFooterNextButton], button[data-automation-id=bottom-navigation-next-button]")).filter(visible).pop();
    if (next) return /^\s*submit\s*$/i.test(next.textContent ?? "") ? "review" : "step";
    if (any("[data-automation-id=applyManually], [data-automation-id=adventureButton], [data-automation-id=continueButton]")) return "start";
    return "unknown";
  });
}
/** Waits until the page is one we know, then says which */
export async function settle(page: Page, tries = 40): Promise<Place> {
  let at: Place = "unknown";
  for (let i = 0; i < tries; i++) {
    const busy = await page.locator("[data-automation-id=loadingSpinner], [data-automation-id=resumeParsing]").filter({ visible: true }).count().catch(() => 1);
    if (!busy) { at = await place(page).catch(() => "unknown" as const); if (at !== "unknown") return at; }
    await page.waitForTimeout(500);
  }
  return at;
}
/** Gets from the job post to the form, or to the sign-in page in front of it. Never uses "Autofill" or "Last application", which fill in guesses. */
export async function begin(page: Page): Promise<Place> {
  let at = await settle(page);
  for (let i = 0; i < 3 && at === "start"; i++) {
    for (const id of ["continueButton", "applyManually", "adventureButton"]) {
      const b = page.locator(`[data-automation-id=${id}]`).filter({ visible: true }).first();
      if (await b.count()) { await b.click(); break; }
    }
    await page.waitForTimeout(1000);
    at = await settle(page);
  }
  return at;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** Reads "Mar 2022", "03/2022", "2022-03" or "3/15/2022". Only what the text really says: a year alone has no month. */
export function parseDate(s: string): { Month?: number; Day?: number; Year?: number } {
  const t = s.trim().toLowerCase();
  const iso = t.match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/), us = t.match(/^(?:(\d{1,2})\/)?(?:(\d{1,2})\/)?(\d{4})$/), word = t.match(/^([a-z]{3})[a-z]*\.?\s+(?:(\d{1,2}),?\s+)?(\d{4})$/);
  const month = iso ? Number(iso[2]) : us?.[1] ? Number(us[1]) : word ? MONTHS.indexOf(word[1]!) + 1 : 0;
  const day = Number(iso?.[3] ?? us?.[2] ?? word?.[2] ?? 0), year = Number(iso?.[1] ?? us?.[3] ?? word?.[3] ?? 0);
  return { ...(month >= 1 && month <= 12 ? { Month: month } : {}), ...(day >= 1 && day <= 31 ? { Day: day } : {}), ...(year ? { Year: year } : {}) };
}

/** What the profile says for one line of a job or school. The label names the job, so a question about it makes sense on its own. */
function rowField(c: Control, p: Profile): { label: string; value: string | null } {
  const l = norm(c.label), job = c.row!.kind === "work" ? p.employment[c.row!.n - 1] : undefined, school = c.row!.kind === "education" ? p.education[c.row!.n - 1] : undefined;
  if (!job && !school) return { label: `${c.label} (${c.row!.kind === "work" ? "job" : "school"} ${c.row!.n})`, value: null };
  const present = Boolean(job && /present|current/i.test(job.end));
  let v = "";
  if (job) {
    if (/currently work/.test(l)) v = present ? "Yes" : "No";
    else if (/title/.test(l)) v = job.title;
    else if (/company|employer/.test(l)) v = job.company;
    else if (/location/.test(l)) v = job.location;
    else if (/^(from|start)/.test(l)) v = job.start;
    else if (/^(to|end)/.test(l)) v = present ? "" : job.end;
    else if (/description|responsibilit/.test(l)) v = job.highlights.map((h) => `- ${h}`).join("\n");
  } else if (school) {
    if (/school|university|institution/.test(l)) v = school.school;
    else if (/degree/.test(l)) v = school.degree;
    else if (/field|major/.test(l)) v = school.field;
    else if (/^(from|start|first)/.test(l)) v = school.start;
    else if (/^(to|end|last)|graduat/.test(l)) v = school.end;
  }
  return { label: `${c.label}: ${job ? `${job.title} at ${job.company}` : school!.school}`, value: v || null };
}

/** Adds an empty row for each job and school in the profile. Rows from an earlier visit are used again. */
async function addRows(page: Page, p: Profile) {
  for (const [title, wanted] of [["Work Experience", p.employment.length], ["Education", p.education.length]] as const) {
    for (let i = 0; i < Math.min(wanted, 12); i++) {
      const more = await page.evaluate(({ title, wanted }) => {
        const heads = Array.from(document.querySelectorAll("h2, h3, h4, h5")), is = (h: Element, re: RegExp) => re.test((h.textContent ?? "").replace(/\*/g, "").trim());
        if (heads.filter((h) => is(h, new RegExp(`^${title} \\d+$`, "i"))).length >= wanted) return false;
        document.querySelectorAll("[data-wd-add]").forEach((e) => e.removeAttribute("data-wd-add"));
        for (let el = heads.find((h) => is(h, new RegExp(`^${title}$`, "i")))?.parentElement; el && el.tagName !== "BODY"; el = el.parentElement) {
          // Another section's button means we have gone too far up
          const buttons = Array.from(el.querySelectorAll("button")).filter((b) => /^add( another)?$/i.test((b.textContent ?? "").trim()));
          if (buttons.length > 1) return false;
          if (buttons[0]) { buttons[0].setAttribute("data-wd-add", ""); return true; }
        }
        return false;
      }, { title, wanted });
      if (!more) break;
      await page.locator("[data-wd-add]").click();
      await page.waitForTimeout(600);
    }
  }
}

const at = (page: Page, i: number) => page.locator(`[data-wd="${i}"]`);
const OPTIONS = "[role=listbox] [role=option]:visible";
const readOptions = async (page: Page) => (await page.locator(OPTIONS).allTextContents()).map((t) => t.replace(/\s+/g, " ").trim());

async function listOptions(page: Page, i: number): Promise<string[]> {
  await at(page, i).locator("button[aria-haspopup=listbox]").first().click();
  await page.locator(OPTIONS).first().waitFor({ timeout: 5000 }).catch(() => undefined);
  const all = (await readOptions(page)).filter((t) => t && !/^select( one)?$/i.test(t));
  await page.keyboard.press("Escape");
  return all;
}

/** Fills one control and checks it. Returns what went wrong, or null. */
async function fillOne(page: Page, i: number, c: Control, value: string | string[], resume: FileUpload): Promise<{ message: string; options?: string[] } | null> {
  const box = at(page, i), values = Array.isArray(value) ? value : [value], v = values[0]!;
  const find = (options: string[]) => options.findIndex((o) => samePlace(c.label, o, v));
  switch (c.widget) {
    case "file":
      if (c.current.some((x) => x.includes(resume.name))) return null;
      await box.setInputFiles({ name: resume.name, mimeType: resume.mimeType, buffer: resume.buffer as never });
      await page.getByText(resume.name).first().waitFor({ timeout: 20_000 }).catch(() => undefined);
      return await page.getByText(resume.name).count() ? null : { message: "The upload did not finish" };
    case "text": {
      if (c.current[0] === v) return null;
      const input = box.locator("input, textarea").first();
      await input.fill(v);
      await input.press("Tab");
      const plain = (s: string) => s.replace(/\W/g, "").toLowerCase(), got = plain(await input.inputValue()), want = plain(v);
      return got.endsWith(want) || (got.length >= 7 && want.endsWith(got)) ? null : { message: "The text did not stay in the box" };
    }
    case "date": {
      const d = parseDate(v) as Record<string, number | undefined>;
      if (c.parts.some((p) => !d[p])) return { message: `Needs the ${c.parts.join(", ").toLowerCase()}` };
      if (c.current[0] === c.parts.map((p) => d[p]).join("/")) return null;
      for (const p of c.parts) {
        const input = box.locator(`[data-automation-id*=dateSection${p}] input, input[data-automation-id*=dateSection${p}]`).first();
        await input.click({ force: true });
        await page.keyboard.press("ControlOrMeta+a");
        await page.keyboard.type(p === "Year" ? String(d[p]) : String(d[p]).padStart(2, "0"));
        if (Number(await input.inputValue()) !== d[p]) return { message: "The date did not stay in the box" };
      }
      await page.keyboard.press("Tab");
      return null;
    }
    case "listbox": {
      if (find(c.current) >= 0) return null;
      await box.locator("button[aria-haspopup=listbox]").first().click();
      await page.locator(OPTIONS).first().waitFor({ timeout: 5000 }).catch(() => undefined);
      const options = await readOptions(page), hit = find(options);
      if (hit < 0) { await page.keyboard.press("Escape"); return { message: "The option is not in the list", options }; }
      await page.locator(OPTIONS).nth(hit).click();
      await page.waitForTimeout(300);
      return find([(await box.locator("button[aria-haspopup=listbox]").first().textContent() ?? "").trim()]) >= 0 ? null : { message: "The option did not stay selected" };
    }
    case "prompt": {
      if (find(c.current) >= 0) return null;
      const input = box.locator("input").first(), found = page.locator("[data-automation-id=promptOption]:visible").filter({ hasNot: page.locator("[data-automation-id=selectedItem]") });
      await input.click();
      await input.fill(v);
      await input.press("Enter");
      await page.waitForTimeout(1200);
      const picked = async () => find((await box.locator("[data-automation-id=selectedItem]").allTextContents()).map((t) => t.trim())) >= 0;
      if (await picked()) return null;   // the only match is chosen for you
      const options = (await found.allTextContents()).map((t) => t.replace(/\s+/g, " ").trim()), hit = find(options);
      if (hit >= 0) { await found.nth(hit).click(); await page.waitForTimeout(400); if (await picked()) return null; }
      await input.fill("").catch(() => undefined);
      await page.keyboard.press("Escape");
      return { message: "The option is not in the list", options: [...new Set(options)].filter(Boolean).slice(0, 60) };
    }
    case "radio": {
      const hit = find(c.options);
      if (hit < 0) return { message: "The option is no longer offered", options: c.options };
      const input = box.locator("input[type=radio]").nth(hit);
      await input.check({ force: true });
      return (await input.isChecked()) ? null : { message: "The option did not stay selected" };
    }
    case "checks": {
      const boxes = box.locator("input[type=checkbox]");
      if (c.type === "checkbox") { const yes = /^yes$/i.test(v); if (yes === Boolean(c.current.length)) return null; await boxes.first().setChecked(yes, { force: true }); return (await boxes.first().isChecked()) === yes ? null : { message: "The box did not stay as set" }; }
      if (values.some((x) => !c.options.includes(x))) return { message: "An option is no longer offered", options: c.options };
      for (const [n, o] of c.options.entries()) await boxes.nth(n).setChecked(values.includes(o), { force: true });
      return null;
    }
  }
}

export interface Walk {
  /** review: everything is filled in. open: answers are missing. The rest needs a person. */
  at: "review" | "open" | "signed_out" | "applied" | "stopped";
  message: string;
  fields: Field[];
  /** Answers the form did not take. A field that is needed then lists what it offers, if known. */
  refused: string[];
  /** Questions from an earlier look that the form no longer asks */
  gone(key: string): boolean;
}
export interface Guide {
  profile: Profile;
  resume: FileUpload;
  /** Today, as M/D/YYYY, for the date next to a signature */
  today: string;
  /** Known answers for these fields, by key */
  decide(fields: Field[]): Answers;
  /** What the profile says, put forward as an answer */
  suggest(key: string, value: string): void;
}

/** Goes through the form from wherever it is up to the review page, filling in what is known */
export async function walk(page: Page, guide: Guide): Promise<Walk> {
  const pages = new Map<string, Set<string>>();
  const out: Walk = { at: "stopped", message: "", fields: [], refused: [], gone: (key) => { const now = pages.get(key.split("/")[0]!); return Boolean(now && !now.has(key)); } };
  const stop = (atPlace: Walk["at"], message: string): Walk => ({ ...out, at: atPlace, message });
  let place = await begin(page);
  for (let n = 0; n < 15; n++) {
    const blocker = await findBlocker(page);
    if (blocker && blocker.kind !== "login") return stop("stopped", blocker.message);
    if (place === "signed_out") return stop("signed_out", "Workday asks you to sign in");
    if (place === "applied") return stop("applied", "Workday says you already applied for this job");
    if (place === "review") return stop("review", "");
    if (place !== "step") return stop("stopped", "The agent did not recognize the page Workday showed");

    let missing = false;
    const done = new Set<string>(), stuck = new Set<string>();
    if (/experience/i.test((await readStep(page)).step)) await addRows(page, guide.profile);
    // An answer can reveal another question, so read the page again until nothing new turns up
    for (let round = 0; round < 15; round++) {
      const { controls } = await readStep(page);
      if (controls.length) pages.set(controls[0]!.key.split("/")[0]!, new Set(controls.map((c) => c.key)));
      let progress = false;
      missing = false;
      for (const [i, c] of controls.entries()) {
        if (done.has(c.key)) continue;
        // The last answer made Workday draw the page again: read it again before going on
        if (!await at(page, i).count()) { progress = true; break; }
        const row = c.row && rowField(c, guide.profile);
        if (row) c.label = row.label;
        if (row?.value) guide.suggest(c.key, row.value);
        else if (c.widget === "date" && /^(today s )?date( signed)?$|^today s date$/.test(norm(c.label))) guide.suggest(c.key, guide.today);
        const field: Field = { key: c.key, label: c.label, type: c.type, required: c.required, options: c.options };
        let answer = guide.decide([field])[c.key];
        // Workday's own choice, such as the country, stands unless we know better
        if (!answer && c.current.length) { done.add(c.key); continue; }
        if (!answer && c.widget === "listbox" && (c.required || row)) { field.options = c.options = await listOptions(page, i); answer = guide.decide([field])[c.key]; }
        const known = out.fields.findIndex((f) => f.key === c.key);
        if (known < 0) out.fields.push(field); else out.fields[known] = field;
        if (!answer) { if (c.required) missing = true; continue; }
        done.add(c.key);
        progress = true;
        // Playwright's messages repeat what was typed, so they are not passed on
        const problem = await fillOne(page, i, c, answer.value, guide.resume).catch(() => ({ message: "The field could not be filled in", options: undefined }));
        if (!problem) continue;
        // Drawn again while it was being checked, so check it on the next round
        if (!await at(page, i).count()) { done.delete(c.key); break; }
        out.refused.push(c.key);
        if (!c.required) continue;
        stuck.add(c.key);
        field.options = c.type === "select" ? problem.options ?? field.options : field.options;
        if (c.widget === "date") field.label = `${field.label} (${c.parts.join(", ").toLowerCase()}, for example ${c.parts.map((p) => ({ Month: "03", Day: "15", Year: "2022" })[p]).join("/")})`;
      }
      if (!progress) break;
      await page.waitForTimeout(400);
    }
    out.fields = out.fields.filter((f) => !out.gone(f.key));
    if (missing || [...stuck].some((key) => !out.gone(key))) return stop("open", "");

    const before = await stamp(page);
    await footer(page).click();
    for (let i = 0; i < 40 && await stamp(page) === before; i++) {
      await page.waitForTimeout(500);
      const wrong = i >= 3 ? await complaints(page) : "";
      if (wrong) return stop("stopped", `Workday did not accept a page: ${wrong}`);
    }
    if (await stamp(page) === before) return stop("stopped", "Workday did not move on to the next page");
    place = await settle(page);
  }
  return stop("stopped", "The form has more pages than expected");
}
const stamp = async (page: Page) => page.evaluate(() => `${document.querySelector("[data-automation-id=progressBarActiveStep]")?.textContent ?? ""}|${Array.from(document.querySelectorAll("h2")).map((h) => h.textContent).join("|")}|${location.pathname}`).catch(() => "moving");
const complaints = async (page: Page) => (await page.locator("[data-automation-id=errorBanner], [data-automation-id=errorMessage], [data-automation-id=inputAlert]").filter({ visible: true }).allTextContents().catch(() => [])).map((t) => t.replace(/\s+/g, " ").trim()).filter(Boolean).join("; ").slice(0, 300);

export const wizard = { walk };
