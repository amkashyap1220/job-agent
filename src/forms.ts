/**
 * Reading and filling in an application form with Playwright.
 * Nothing here knows about the database or presses submit on its own.
 */
import type { Page } from "@cloudflare/playwright";
import type { Answer, Answers, Field, FieldType } from "./schema";
import { norm, samePlace } from "./util";

export interface PageField extends Field {
  /** Other names the same control goes by (id and name often differ) */
  aliases: string[];
  widget: "input" | "select" | "radio" | "checks" | "combobox" | "buttons" | "file";
}
export interface FileUpload { name: string; mimeType: string; buffer: Uint8Array }

/** Reads every visible control and marks each with data-ja, so fill() finds the same one */
export async function readForm(page: Page): Promise<PageField[]> {
  // Runs inside the page, so it can't use anything from this file
  return page.evaluate(() => {
    type W = "input" | "select" | "radio" | "checks" | "combobox" | "buttons" | "file";
    type F = { key: string; label: string; type: "text" | "textarea" | "select" | "multiselect" | "checkbox" | "file"; required: boolean; options: string[]; aliases: string[]; widget: W };
    const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
    const visible = (el: Element) => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
    const words = (el: Element | null) => {
      if (!el) return "";
      const copy = el.cloneNode(true) as Element;
      copy.querySelectorAll("input, select, textarea, button, ul, svg, script, style, [role=listbox], [aria-hidden=true]").forEach((x) => x.remove());
      return clean(copy.textContent);
    };
    const byIds = (ids: string | null) => clean((ids ?? "").split(/\s+/).filter(Boolean).map((id) => words(document.getElementById(id))).join(" "));
    const ownLabel = (el: Element) => {
      const input = el as HTMLInputElement;
      return byIds(el.getAttribute("aria-labelledby")) || clean(Array.from(input.labels ?? []).map(words).join(" ")) || clean(el.getAttribute("aria-label"));
    };
    /** The question above a control: a legend, a labelled group, or the nearest label-like text */
    const question = (el: Element) => {
      const group = el.closest("fieldset, [role=radiogroup], [role=group]");
      if (group) {
        const t = words(group.querySelector("legend")) || byIds(group.getAttribute("aria-labelledby")) || clean(group.getAttribute("aria-label"));
        if (t) return t;
      }
      for (let p = el.parentElement, i = 0; p && i < 6 && p.tagName !== "FORM"; p = p.parentElement, i++) {
        for (const c of Array.from(p.querySelectorAll("label, [class*=label], [class*=question], h3, h4"))) {
          const forId = c.getAttribute("for");
          if (!c.contains(el) && !(forId && document.getElementById(forId)?.matches("[type=radio], [type=checkbox]")) && !c.querySelector("input") && words(c)) return words(c);
        }
      }
      return "";
    };
    const starred = (s: string) => /(\*|✱|\(required\))\s*$/i.test(s);
    const bare = (s: string) => clean(s.replace(/(\*|✱|\(required\))\s*$/i, ""));

    const root = document.querySelector("form") ? Array.from(document.querySelectorAll("form")).sort((a, b) => b.querySelectorAll("input, textarea, select").length - a.querySelectorAll("input, textarea, select").length)[0]! : document.body;
    const out: F[] = [], seen = new Set<Element>(), keys = new Set<string>();
    let n = 0;
    const add = (els: Element[], f: Omit<F, "key" | "aliases">, names: (string | null | undefined)[]) => {
      const aliases = Array.from(new Set(names.map((x) => clean(x).replace(/\[\]$/, "")).filter(Boolean)));
      let key = aliases[0] || f.label.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 80) || `field_${n}`;
      while (keys.has(key)) key += "_";
      keys.add(key);
      els.forEach((e) => { e.setAttribute("data-ja", String(n)); seen.add(e); });
      n++;
      out.push({ key, aliases, ...f });
    };

    for (const el of Array.from(root.querySelectorAll("input, textarea, select, button"))) {
      if (seen.has(el)) continue;
      const input = el as HTMLInputElement, type = (el.getAttribute("type") ?? "text").toLowerCase();

      if (el.tagName === "BUTTON") {
        // Yes/No shown as a pair of buttons
        const pair = Array.from(el.parentElement!.children).filter((c) => c.tagName === "BUTTON");
        const texts = pair.map((b) => clean(b.textContent));
        if (pair.length !== 2 || texts[0]!.toLowerCase() !== "yes" || texts[1]!.toLowerCase() !== "no" || !visible(el)) continue;
        const q = question(el), hidden = el.parentElement!.querySelector("input");
        if (hidden) seen.add(hidden);
        add(pair, { label: bare(q), type: "select", required: starred(q) || Boolean(hidden?.required), options: texts, widget: "buttons" }, [hidden?.name]);
        continue;
      }
      if (["hidden", "submit", "button", "image", "reset", "search"].includes(type) || input.disabled) continue;
      // Spam traps and anti-bot fields are left alone
      if (/captcha/i.test(`${input.name} ${input.id}`)) continue;

      if (type === "file") {
        // File inputs are often invisible behind a button
        const own = ownLabel(el), above = question(el);
        // The input's own label is often just "Attach"
        const label = /resume|\bcv\b/i.test(own) ? own : above || own;
        const isResume = !/resume|\bcv\b/i.test(label) && /resume|\bcv\b/i.test(`${input.id} ${input.name}`);
        add([el], { label: isResume ? "Resume" : bare(label), type: "file", required: input.required || starred(own) || starred(above), options: [], widget: "file" }, [input.name, input.id]);
        continue;
      }
      if (type === "radio" || type === "checkbox") {
        const group = input.name ? Array.from(root.querySelectorAll<HTMLInputElement>(`input[type=${type}]`)).filter((x) => x.name === input.name) : [input];
        if (!group.some((g) => visible(g) || Array.from(g.labels ?? []).some(visible))) { group.forEach((g) => seen.add(g)); continue; }
        const options = group.map((g) => bare(ownLabel(g)) || g.value);
        const q = question(el);
        if (type === "checkbox" && group.length === 1) {
          add(group, { label: bare(options[0]!) || bare(q), type: "checkbox", required: input.required || starred(ownLabel(el)), options: [], widget: "checks" }, [input.name, input.id]);
        } else {
          add(group, { label: bare(q), type: type === "radio" ? "select" : "multiselect", required: group.some((g) => g.required || g.getAttribute("aria-required") === "true") || starred(q), options, widget: type === "radio" ? "radio" : "checks" }, [input.name]);
        }
        continue;
      }
      if (!visible(el)) continue;
      const label = ownLabel(el) || question(el) || clean(input.placeholder);
      const required = input.required || el.getAttribute("aria-required") === "true" || starred(label);
      const names = [input.name, input.id];
      if (el.tagName === "SELECT") {
        const sel = el as unknown as HTMLSelectElement;
        const options = Array.from(sel.options).filter((o) => o.value !== "" && !o.disabled).map((o) => clean(o.textContent));
        add([el], { label: bare(label), type: sel.multiple ? "multiselect" : "select", required, options, widget: "select" }, names);
      } else if (el.getAttribute("role") === "combobox") {
        add([el], { label: bare(label), type: "select", required, options: [], widget: "combobox" }, names);
      } else {
        add([el], { label: bare(label), type: el.tagName === "TEXTAREA" ? "textarea" : "text", required, options: [], widget: "input" }, names);
      }
    }
    return out;
  });
}

/** Finds the prepared field that a control on the page belongs to */
export const match = <T extends Field>(control: PageField, fields: T[]): T | undefined =>
  fields.find((f) => control.key === f.key || control.aliases.includes(f.key.replace(/\[\]$/, ""))) ?? fields.find((f) => f.label && norm(f.label) === norm(control.label));

/** Some career pages keep the form behind an "Apply" tab next to the job description */
export async function showForm(page: Page): Promise<void> {
  const box = page.locator("input[type=email]:visible, input[name*=email i]:visible").first();
  if (await box.count()) return;
  for (const role of ["tab", "link", "button"] as const) {
    const tab = page.getByRole(role, { name: /^(apply( now| here| for this (job|position))?|application( form)?)$/i }).first();
    if (!await tab.count()) continue;
    await tab.click();
    await box.waitFor({ timeout: 8000 }).catch(() => undefined);
    return;
  }
}

export type Blocker = { kind: "captcha" | "login" | "blocked"; message: string };

/** Anything that needs a person. The agent stops here and never tries to get around it. */
export async function findBlocker(page: Page, status?: number): Promise<Blocker | null> {
  if (status === 401 || status === 403 || status === 429) return { kind: "blocked", message: `The site refused the visit (${status})` };
  const found = await page.evaluate(() => {
    const shown = (el: Element) => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 60 && r.height > 60 && s.visibility !== "hidden" && s.opacity !== "0" && r.bottom > 0; };
    const frames = Array.from(document.querySelectorAll("iframe"));
    // An invisible background check has no box to tick, so only what a person would see counts
    if (frames.some((f) => /recaptcha|hcaptcha|challenges\.cloudflare\.com|arkoselabs|funcaptcha/i.test(f.src) && shown(f) && !f.closest(".grecaptcha-badge"))) return "captcha";
    if (/just a moment|attention required|verify you are human|are you a robot|access denied/i.test(document.title)) return "blocked";
    if (Array.from(document.querySelectorAll("input[type=password]")).some((e) => e.getBoundingClientRect().width > 0)) return "login";
    return null;
  });
  if (found === "captcha") return { kind: "captcha", message: "The site shows a CAPTCHA" };
  if (found === "login") return { kind: "login", message: "The site asks you to sign in or create an account" };
  if (found) return { kind: "blocked", message: "The site shows a security check" };
  return null;
}

/** Fills one control and reads it back. Returns what went wrong, or null. */
async function fillOne(page: Page, index: number, control: PageField, answer: Answer, resume: FileUpload): Promise<string | null> {
  const at = page.locator(`[data-ja="${index}"]`);
  const values = Array.isArray(answer.value) ? answer.value : [answer.value];
  const optionIndex = (v: string) => control.options.findIndex((o) => samePlace(control.label, o, v));
  switch (control.widget) {
    case "file": {
      await at.setInputFiles({ name: resume.name, mimeType: resume.mimeType, buffer: resume.buffer as never });
      return null;
    }
    case "input": {
      await at.fill(values[0]!);
      // Phone boxes and the like may reformat, so compare letters and digits only
      const got = (await at.inputValue()).replace(/\W/g, "").toLowerCase(), want = values[0]!.replace(/\W/g, "").toLowerCase();
      return got.endsWith(want) || (got && want.endsWith(got) && got.length >= 7) ? null : "The text did not stay in the box";
    }
    case "select": {
      const picks = values.map((v) => control.options[optionIndex(v)]);
      if (picks.some((p) => !p)) return "The option is no longer offered";
      await at.selectOption(picks.map((label) => ({ label: label! })));
      return null;
    }
    case "radio": {
      const i = optionIndex(values[0]!);
      if (i < 0) return "The option is no longer offered";
      await at.nth(i).check({ force: true });
      return (await at.nth(i).isChecked()) ? null : "The option did not stay selected";
    }
    case "checks": {
      if (control.type === "checkbox") {
        const yes = /^yes$/i.test(values[0]!);
        await at.setChecked(yes, { force: true });
        return (await at.isChecked()) === yes ? null : "The box did not stay as set";
      }
      const wanted = values.map(optionIndex);
      if (wanted.includes(-1)) return "An option is no longer offered";
      for (let i = 0; i < control.options.length; i++) await at.nth(i).setChecked(wanted.includes(i), { force: true });
      return null;
    }
    case "buttons": {
      const i = optionIndex(values[0]!);
      if (i < 0) return "The option is no longer offered";
      await at.nth(i).click();
      return null;
    }
    case "combobox": {
      await at.click();
      // Typing "TX" would hide "Texas" from the list, but both start with the same letter
      const short = /\b(state|country)\b/i.test(control.label) && values[0]!.length <= 3;
      await at.pressSequentially(short ? values[0]![0]! : values[0]!, { delay: 10 });
      const options = page.locator("[role=option]:visible");
      await options.first().waitFor({ timeout: 6000 }).catch(() => undefined);
      const texts = await options.allTextContents();
      const exact = texts.findIndex((t) => samePlace(control.label, t, values[0]!));
      // Place pickers list "Chicago, Illinois, United States" for "Chicago, IL": take it only when it is the one match
      const city = norm(values[0]!.split(",")[0]!);
      const near = /location|city/i.test(control.label) ? texts.flatMap((t, i) => (norm(t.split(",")[0]!) === city ? [i] : [])) : [];
      const i = exact >= 0 ? exact : near.length === 1 ? near[0]! : -1;
      if (i < 0) { await page.keyboard.press("Escape"); return "The option is not in the list"; }
      await options.nth(i).click();
      return null;
    }
  }
}

export interface FillResult {
  /** Required questions on the page that nobody has answered yet */
  missing: PageField[];
  problems: { field: PageField; message: string }[];
}

export async function fill(page: Page, fields: Field[], answers: Answers, resume: FileUpload): Promise<FillResult> {
  const result: FillResult = { missing: [], problems: [] };
  const done = new Set<string>();
  // Answering one question can reveal another, so read the form again until nothing new turns up
  for (let round = 0; round < 4; round++) {
    const controls = await readForm(page);
    let progress = false;
    result.missing = [];
    for (const [i, control] of controls.entries()) {
      if (done.has(control.key)) continue;
      const field = match(control, fields) ?? control;
      const answer = answers[field.key];
      if (!answer) { if (control.required || field.required) result.missing.push({ ...control, label: field.label || control.label, options: control.options.length ? control.options : field.options }); continue; }
      done.add(control.key);
      progress = true;
      const problem = await fillOne(page, i, control, answer, resume).catch((e: Error) => e.message.split("\n")[0]!);
      if (problem) result.problems.push({ field: control, message: problem });
      if (control.widget === "file") await page.waitForTimeout(1500);   // the site may read the file and refill boxes
    }
    if (!progress) break;
    await page.waitForTimeout(150);
  }
  return result;
}

const THANKS = /thank(s| you) for (applying|your (application|interest|submission))|application (has been |was |is )?(successfully )?(submitted|received|sent)|we('ve| have) received your application|successfully (applied|submitted)/i;

/** What the page says after submit was pressed */
export async function outcome(page: Page, before: string): Promise<"sent" | "not_sent" | "unknown"> {
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(1000);
    const state = await page.evaluate(() => ({
      text: document.body.innerText.slice(0, 20_000), url: location.href,
      invalid: Array.from(document.querySelectorAll("[aria-invalid=true], :user-invalid")).some((e) => e.getBoundingClientRect().width > 0),
    })).catch(() => null);   // the page may be moving to the next one
    if (!state) continue;
    if ((state.url !== before && /thank|confirm|success|submitted|completed/i.test(new URL(state.url).pathname)) || (THANKS.test(state.text) && !THANKS.test(beforeText.get(page) ?? ""))) return "sent";
    if (state.invalid && i >= 2) return "not_sent";
  }
  return "unknown";
}
const beforeText = new WeakMap<Page, string>();

export async function pressSubmit(page: Page, button = submitButton(page)): Promise<{ result: "sent" | "not_sent" | "unknown"; posted: boolean }> {
  beforeText.set(page, await page.evaluate(() => document.body.innerText.slice(0, 20_000)));
  const before = page.url();
  let posted = false;
  page.on("request", (r) => { if (r.method() !== "GET" && !/captcha|analytics|segment|sentry|datadog|google|doubleclick/i.test(r.url())) posted = true; });
  await button.click();
  return { result: await outcome(page, before), posted };
}
export const submitButton = (page: Page) => page.getByRole("button", { name: /^(submit( your)?( application)?|send application|send|apply)$/i }).last();

export type { FieldType };
