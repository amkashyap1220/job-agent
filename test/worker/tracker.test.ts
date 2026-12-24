import { describe, expect, it, vi } from "vitest";
import { recordApplied } from "../../src/applied";
import { cleanUp } from "../../src/cleanup";
import { syncCalendar } from "../../src/calendar";
import { vaultPut } from "../../src/crypto";
import { getJob } from "../../src/db";
import { discover, queueLeads } from "../../src/discovery";
import { readMail } from "../../src/email";
import { inviteText } from "../../src/gmail";
import { claim, finish } from "../../src/thinking";
import { holiday, moment, pickSlot } from "../../src/time";
import { actions, answerNext, call, env, job, ready, status, web } from "./help";

const DAY = 86_400_000, HOUR = 3_600_000, TZ = "America/Chicago";
const b64 = (s: string) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_");
interface M { id: string; thread: string; ago: number; from: string; to?: string; subject: string; text: string; sent?: boolean; ics?: string }

/** Gmail and Google Calendar, kept in memory */
function google(mails: M[], entries: any[] = []) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: any, init: RequestInit = {}) => {
    const url = new URL(String(input.url ?? input)), method = init.method ?? "GET";
    if (url.host === "oauth2.googleapis.com") return Response.json({ access_token: "a" });
    if (url.host === "www.googleapis.com") {
      calls.push(method);
      const id = url.pathname.split("/events/")[1], body = init.body ? JSON.parse(String(init.body)) : {}, at = entries.find((e) => e.id === id);
      if (method === "GET") return Response.json({ items: entries });
      if (method === "POST") { entries.push(body); return Response.json(body); }
      if (method === "PATCH") { Object.assign(at, body); return Response.json(at); }
      at.status = "cancelled"; return new Response(null, { status: 204 });
    }
    const att = url.pathname.match(/messages\/(\w+)\/attachments/)?.[1], id = url.pathname.match(/messages\/(\w+)$/)?.[1];
    if (att) return Response.json({ data: b64(mails.find((m) => m.id === att)!.ics!) });
    if (id) {
      const m = mails.find((x) => x.id === id)!, text = { mimeType: "text/plain", body: { data: b64(m.text) } };
      return Response.json({ id, threadId: m.thread, internalDate: String(Date.now() - m.ago * DAY), labelIds: m.sent ? ["SENT"] : ["INBOX"], payload: { mimeType: "multipart/mixed", headers: [{ name: "From", value: m.from }, { name: "To", value: m.to ?? "sam@example.com" }, { name: "Subject", value: m.subject }], parts: [text, ...(m.ics ? [{ mimeType: "application/ics", filename: "invite.ics", body: { attachmentId: "x" } }] : [])] } });
    }
    return Response.json({ messages: [...mails].sort((a, b) => a.ago - b.ago).map((m) => ({ id: m.id, threadId: m.thread })) });
  }));
  return { entries, calls };
}
const connected = async () => { await ready({ agentEnabled: false }); await vaultPut(env, "gmail", "r"); await env.DB.prepare("INSERT INTO calendar_sync (id, granted) VALUES (1, 1)").run(); };
const applied = async (over = {}) => recordApplied(env, (await getJob(env, await job(over)))!, "Alex");
const base = { applicationId: null, company: "", role: "", confidence: "high", evidence: "x", summary: "s", people: [] };
const got = (o: object) => ({ ...base, kind: "interview", candidateApplied: true, needsReply: false, schedule: [], ...o });
const when = { eventId: null, start: "", end: "", opens: "", due: "", timezone: TZ, minutes: null, link: "", evidence: "" };
/** Wall time in Chicago, some days from now */
const local = (days: number, clock: string) => `${new Date(Date.now() + days * DAY).toISOString().slice(0, 10)}T${clock}`;
const events = async () => (await env.DB.prepare("SELECT * FROM events ORDER BY id").all<any>()).results;

describe("email in both directions", () => {
  it("follows one interview through three conversations and two sender addresses", async () => {
    await connected(); const app = await applied({ company: "Gamma Supply" });
    const day = local(12, "11:30"), line = `Your video interview is set for ${day}.`;
    google([
      { id: "a1", thread: "t1", ago: 5, from: "Gamma Supply <x@relay.example>", subject: "Interview request", text: "Gamma Supply asks: which times suit you?" },
      { id: "a2", thread: "t2", ago: 3, from: "sam@example.com", to: "Robin Vale <robin@gammasupply.example>", subject: "Interview times", text: "Any time next week works.", sent: true },
      { id: "a3", thread: "t3", ago: 0, from: "Robin Vale <robin@gammasupply.example>", subject: "Video interview", text: `${line} Please confirm. Robin Vale, Recruiter, https://www.linkedin.com/in/robin-vale-1`, ics: "BEGIN:VCALENDAR\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:uid-1\r\nSUMMARY:Video\r\n  call\r\nEND:VEVENT\r\nEND:VCALENDAR" }]);
    await readMail(env);
    const [first, second] = await claim(env, 5);
    expect(JSON.parse(first!.input).emails[1].text).toContain("SUMMARY:Video call");
    const robin = { name: "Robin Vale", title: "Recruiter", email: "robin@gammasupply.example", phone: "555", linkedin: "https://www.linkedin.com/in/robin-vale-1" };
    expect(await finish(env, first!.id, { readings: [
      got({ emailId: "a1", applicationId: app, evidence: "which times suit you?", needsReply: true }),
      got({ emailId: "a3", applicationId: app, evidence: line, needsReply: true, people: [robin, { ...robin, name: "Made Up" }], schedule: [{ ...when, type: "fixed", what: "interview", start: day, minutes: 30, evidence: line }] })] })).toBeNull();
    // Only the newest question is still open: the earlier one was answered in another conversation
    expect(await finish(env, second!.id, { readings: [{ ...base, emailId: "a2", kind: "reply", applicationId: app, evidence: "Any time next week works." }] })).toBeNull();
    expect((await call("/emails")).body.unanswered.map((m: any) => m.id)).toEqual(["a3"]);
    const page = (await call(`/applications/${app}`)).body;
    expect(page.app.status).toBe("interview");
    expect(page.emails.map((m: any) => [m.id, m.direction, m.unanswered])).toEqual([["a3", "in", 1], ["a2", "out", 0], ["a1", "in", 0]]);
    expect(page.emails[1].body).toBe("Any time next week works.");
    expect(page.people).toMatchObject([{ name: "Robin Vale", linkedin: "https://www.linkedin.com/in/robin-vale-1", linkedin_sure: 1, phone: "" }]);
    expect(page.events).toMatchObject([{ title: "Interview: Gamma Supply", starts_at: moment(day, TZ), minutes: 30 }]);
    expect((await events())[0].invite).toBe("uid-1");
    // A reply counts as soon as it is sent, before Claude reads it
    await env.DB.prepare("INSERT INTO emails (id, thread_id, sender, subject, received_at, kind, direction, created_at) VALUES ('a4', 't3', '', '', ?, 'unread', 'out', 1)").bind(Date.now() + 1000).run();
    expect((await call("/emails")).body.unanswered).toEqual([]);
  });
  it("also looks for people it knows, under any subject", async () => {
    await connected(); const app = await applied(); google([]);
    await env.DB.prepare("INSERT INTO contacts (application_id, name, name_key, email) VALUES (?, 'Robin Vale', 'robin vale', 'Robin@gamma.example')").bind(app).run();
    await readMail(env);
    const asked = vi.mocked(fetch).mock.calls.map(([u]) => new URL(String(u)).searchParams.get("q") ?? "");
    expect(asked.some((q) => q.startsWith("{from:robin@gamma.example to:robin@gamma.example}"))).toBe(true); expect(asked.some((q) => q.startsWith("in:sent {resume"))).toBe(true);
  });
  it("goes back two months again after the search was widened", async () => {
    await connected(); google([]);
    await env.DB.prepare("INSERT INTO mail_sync (id, since, imported, behind, sent) VALUES (1, ?, 1, 0, 1)").bind(Date.now() - 2 * DAY).run();
    const days = () => vi.mocked(fetch).mock.calls.flatMap(([u]) => new URL(String(u)).searchParams.get("q")?.match(/after:(\d+)/)?.[1] ?? []).map((s) => Math.round((Date.now() - Number(s) * 1000) / DAY));
    await readMail(env); expect(new Set(days())).toEqual(new Set([61]));
    vi.mocked(fetch).mockClear(); await readMail(env); expect(new Set(days())).toEqual(new Set([2]));
  });
  it("keeps nothing of sent mail that is not about a job", async () => {
    await connected(); google([{ id: "p1", thread: "p", ago: 1, from: "sam@example.com", to: "friend@example.com", subject: "New role as an uncle", text: "Hi", sent: true }]);
    await readMail(env); await answerNext({ readings: [{ ...base, emailId: "p1", kind: "other" }] });
    expect(await env.DB.prepare("SELECT kind, subject, recipient, body FROM emails").first()).toEqual({ kind: "other", subject: "", recipient: "", body: null });
  });
  it("collects details of emails that were read before they were kept", async () => {
    await connected(); const app = await applied({ company: "Delta" }), due = local(6, "23:59"), line = `Finish the test by ${due}.`;
    google([{ id: "o1", thread: "o", ago: 1, from: "Delta <hr@delta.example>", subject: "Your test", text: line }]);
    await env.DB.prepare("INSERT INTO emails (id, thread_id, sender, subject, received_at, kind, application_id, again, created_at) VALUES ('o1', 'o', 'x', 'Your test', ?, 'assessment', ?, 1, 1)").bind(Date.now() - DAY, app).run();
    await readMail(env);
    const { row, problem } = await answerNext({ readings: [{ emailId: "o1", needsReply: false, people: [], schedule: [{ ...when, type: "window", what: "assessment", due, minutes: 90, evidence: line }] }] });
    expect(problem).toBeNull(); expect(row.kind).toBe("details");
    expect((await call(`/applications/${app}`)).body).toMatchObject({ emails: [{ body: line }], events: [{ title: "Assessment: Delta", fixed: 0, due_at: moment(due, TZ), minutes: 90 }] });
  });
  it("takes the start link from the testing site's email, also when the employer's email came later", async () => {
    await connected(); const app = await applied({ company: "Delta" }), due = local(6, "15:00"), line = "The test has a 7-day window.", link = "http://url1.tests.example/ls/click?upn=u001.a-2Bb";
    google([{ id: "o1", thread: "o", ago: 1, from: "Tests <no-reply@tests.example>", subject: "Your test", text: `${line} Start (${link})` }]);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO emails (id, thread_id, sender, subject, received_at, kind, application_id, again, created_at) VALUES ('o1', 'o', 'x', 'Your test', ?1, 'assessment', ?2, 1, 1), ('o2', 'p', 'x', 'Your test', ?1 + 90000, 'assessment', ?2, 0, 1)").bind(Date.now() - DAY, app),
      env.DB.prepare("INSERT INTO events (what, title, application_id, email_id, thread_id, fixed, due_at, minutes, created_at, updated_at) VALUES ('assessment', 'Assessment: Delta', ?, 'o2', 'p', 0, ?, 90, 1, 1)").bind(app, moment(due, TZ)! + 90_000)]);
    await readMail(env);
    await answerNext({ readings: [{ emailId: "o1", needsReply: false, people: [], schedule: [{ ...when, type: "window", what: "assessment", due, minutes: 90, link, evidence: line }] }] });
    expect(await events()).toMatchObject([{ title: "Assessment: Delta", link }]);
  });
  it("asks about a date that the email does not really give", async () => {
    await connected(); const app = await applied(); google([{ id: "q1", thread: "q", ago: 0, from: "a@b.example", subject: "Talk", text: "Let's talk soon." }]);
    await readMail(env); await answerNext({ readings: [got({ emailId: "q1", applicationId: app, evidence: "Let's talk soon.", schedule: [{ ...when, type: "fixed", what: "call", start: local(2, "10:00"), evidence: "Tomorrow at ten" }] })] });
    expect(await events()).toEqual([]); expect(await actions("date_check")).toHaveLength(1);
  });
  it("reads an invitation's own times, not those of its time zone", () => {
    expect(inviteText("BEGIN:VCALENDAR\nBEGIN:VTIMEZONE\nDTSTART:16010101T000000\nEND:VTIMEZONE\nBEGIN:VEVENT\nUID:1\nDTSTART;TZID=X:20270105T113000\nEND:VEVENT")).toEqual({ uid: "1", text: "Attached calendar invitation:\nDTSTART;TZID=X:20270105T113000" });
  });
});

describe("calendar", () => {
  const add = async (o: Record<string, unknown>) => {
    const e: Record<string, unknown> = { what: "interview", title: "Interview: Gamma Supply", fixed: 1, minutes: 30, created_at: 1, updated_at: 1, ...o }, keys = Object.keys(e);
    return (await env.DB.prepare(`INSERT INTO events (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")}) RETURNING id`).bind(...Object.values(e)).first<{ id: number }>())!.id;
  };
  const at = Math.ceil(Date.now() / HOUR) * HOUR + 10 * DAY, fixed = { starts_at: at, ends_at: at + HOUR / 2 };
  const entry = (summary: string, start = at, o = {}) => ({ id: `g${summary.length}`, summary, start: { dateTime: new Date(start).toISOString() }, end: { dateTime: new Date(start + HOUR).toISOString() }, ...o });

  it("adds an interview once, and follows changes on both sides", async () => {
    await connected(); const id = await add(fixed), { entries, calls } = google([]);
    await syncCalendar(env); await syncCalendar(env);
    expect(entries).toHaveLength(1); expect(calls.filter((c) => c !== "GET")).toEqual(["POST"]);
    // Alex moves it on the calendar
    entries[0].start.dateTime = new Date(at + HOUR).toISOString(); entries[0].end.dateTime = new Date(at + 2 * HOUR).toISOString();
    await syncCalendar(env); expect((await events())[0].starts_at).toBe(at + HOUR);
    // Alex deletes it: it stays off
    entries[0].status = "cancelled"; await env.DB.prepare("UPDATE events SET dirty = 1").run(); await syncCalendar(env); await syncCalendar(env);
    expect(entries).toHaveLength(1); expect((await call("/events")).body.events).toMatchObject([{ id, calendar_id: "none", status: "open" }]);
  });
  it.each([
    ["typed in with the company's name", entry("gamma"), "Interview: Gamma Supply"], ["typed in without it", entry("video interview"), "Interview: Gamma Supply"],
    ["typed in as an all-day note", { id: "d", summary: "Gamma!!", start: { date: new Date(at - 6 * HOUR).toISOString().slice(0, 10) }, end: { date: new Date(at - 6 * HOUR + DAY).toISOString().slice(0, 10) } }, "Interview: Gamma Supply"],
    ["from the invitation", entry("Chat", at, { iCalUID: "uid-1" }), "Interview: Gamma Supply"],
  ])("adds nothing if it is already there, %s", async (_n, there, title) => {
    await connected(); await add({ ...fixed, title, invite: "uid-1" });
    const { entries, calls } = google([], [there]); await syncCalendar(env); await syncCalendar(env);
    expect(entries).toHaveLength(1); expect(calls.every((c) => c === "GET")).toBe(true);
    expect((await events())[0]).toMatchObject({ calendar_id: there.id, calendar_own: 0 });
    // Calling it off never touches Alex's own entry
    await call(`/events/${(await events())[0].id}/cancelled`, "POST", {}); await syncCalendar(env);
    expect(calls.every((c) => c === "GET")).toBe(true);
  });
  it("asks when something else is at the same time, and adds it only after a no", async () => {
    await connected(); await add(fixed); const { entries } = google([], [entry("Dentist")]);
    await syncCalendar(env); await syncCalendar(env);
    expect(entries).toHaveLength(1);
    const [item, ...more] = await actions("calendar_check"); expect(more).toEqual([]);
    const { event, entry: other } = JSON.parse(item.payload);
    await call(`/events/${event}/same`, "POST", { entry: other, same: false }); await syncCalendar(env);
    expect(entries).toHaveLength(2);
  });
  it("takes its own entry off when the invitation shows up later", async () => {
    await connected(); await add({ ...fixed, invite: "uid-1" }); const { entries } = google([]);
    await syncCalendar(env); entries.push(entry("Video call", at, { iCalUID: "uid-1" })); await syncCalendar(env);
    expect(entries.map((e) => e.status)).toEqual(["cancelled", undefined]);
  });
  it("plans an assessment before its deadline, around what is there, and only once", async () => {
    await connected(); const due = at; await add({ what: "assessment", title: "Assessment: Delta Trading", fixed: 0, minutes: 90, due_at: due }); await add(fixed);
    const { entries } = google([]); await syncCalendar(env); await syncCalendar(env);
    const [test, talk, ...more] = [...entries].sort((a) => (a.summary.startsWith("Assessment") ? -1 : 1)); expect(more).toEqual([]);
    expect(talk.summary).toBe("Interview: Gamma Supply"); expect(test.summary).toMatch(/^Assessment: Delta Trading \(due /);
    expect(Date.parse(test.end.dateTime) - Date.parse(test.start.dateTime)).toBe(1.5 * HOUR); expect(Date.parse(test.end.dateTime)).toBeLessThan(due);
  });
  it.each([[false], [true]])("joins one test announced by the employer and by the testing site (already on the calendar: %s)", async (placed) => {
    await connected(); const app = await applied({ company: "Delta Trading" }), test = { what: "assessment", fixed: 0, minutes: 90 };
    await env.DB.prepare("INSERT INTO emails (id, thread_id, sender, subject, received_at, kind, created_at) VALUES ('s1', 's', 'x', 'Test', 1, 'assessment', 1)").run();
    const on = (id: string) => (placed ? { starts_at: at - 2 * DAY, ends_at: at - 2 * DAY + 1.5 * HOUR, calendar_id: id, dirty: 0 } : {});
    const site = await add({ ...test, title: "Assessment: Testsite", due_at: at, link: "https://tests.example/1", email_id: "s1", ...on("a") }), own = await add({ ...test, title: "Assessment: Delta Trading", due_at: at + 120_000, application_id: app, ...on("b") });
    const other = await applied({ company: "Gamma" }); await add({ ...test, title: "Assessment: Gamma", due_at: at, application_id: other });
    const mine = (id: string, e: number) => entry("x", at - 2 * DAY, { id, extendedProperties: { private: { jobAgent: String(e) } } });
    const { entries } = google([], placed ? [mine("a", site), mine("b", own)] : []); await syncCalendar(env); await syncCalendar(env);
    expect(entries.filter((e) => e.status !== "cancelled").map((e) => e.summary.replace(/ \(.*/, "")).sort()).toEqual(["Assessment: Delta Trading", "Assessment: Gamma"]);
    expect((await events()).filter((e) => e.status === "open").map((e) => [e.title, e.link])).toEqual([["Assessment: Delta Trading", "https://tests.example/1"], ["Assessment: Gamma", ""]]);
    expect(await env.DB.prepare("SELECT application_id, again FROM emails").first()).toEqual({ application_id: app, again: 1 });
  });
  it("uses the time Alex already planned for an assessment", async () => {
    await connected(); await add({ what: "assessment", title: "Assessment: Delta Trading", fixed: 0, minutes: 90, due_at: at });
    const { entries } = google([], [entry("delta c# thing", at - 3 * DAY)]); await syncCalendar(env);
    expect(entries).toHaveLength(1); expect((await events())[0]).toMatchObject({ starts_at: at - 3 * DAY, calendar_own: 0 });
  });
  it("says what to do when Google's calendar service is off", async () => {
    await connected(); await add(fixed);
    web({ "oauth2.googleapis.com": { access_token: "a" }, "www.googleapis.com": Response.json({ error: { status: "SERVICE_DISABLED", message: "visit https://console.developers.google.com/apis/api/calendar-json.googleapis.com/overview?project=1 then" } }, { status: 403 }) });
    await expect(syncCalendar(env)).rejects.toMatchObject({ url: "https://console.developers.google.com/apis/api/calendar-json.googleapis.com/overview?project=1" });
  });
  it("picks a sensible time", () => {
    const o = { now: moment("2026-12-24T09:00", TZ)!, opens: null, due: moment("2026-12-28T23:59", TZ)!, minutes: 90, busy: [], busyDays: new Set<string>(), tz: TZ, weekday: { from: "17:30", to: "21:00" }, weekend: { from: "10:00", to: "17:00" } };
    const say = (x: object) => { const s = pickSlot({ ...o, ...x }); return s && new Date(s.start).toLocaleString("sv", { timeZone: TZ }).slice(0, 16); };
    expect(say({})).toBe("2026-12-26 10:00");   // not on Christmas Day
    expect(say({ busy: [{ start: moment("2026-12-26T11:00", TZ)!, end: moment("2026-12-26T12:00", TZ)! }] })).toBe("2026-12-26 12:30");
    expect(say({ busyDays: new Set(["2026-12-26", "2026-12-27"]) })).toBe("2026-12-28 17:30");
    expect(say({ due: moment("2026-12-25T23:59", TZ)! })).toBe("2026-12-24 17:30");
    expect(say({ due: moment("2026-12-24T12:00", TZ)! })).toBeNull();
    expect(moment("2026-07-01T12:00", TZ)).toBe(Date.UTC(2026, 6, 1, 17)); expect(moment("2026-02-30", TZ)).toBeNull();
    expect(["2027-01-18", "2026-11-26", "2027-05-31"].every(holiday)).toBe(true); expect(holiday("2026-12-26")).toBe(false);
  });
});

describe("clearing old jobs", () => {
  const synced = () => env.DB.prepare("INSERT INTO mail_sync (id, since, imported, behind, sent) VALUES (1, 0, 1, 0, 1)").run();
  const old = async (days: number, over = {}) => { const id = await applied(over), t = Date.now() - days * DAY; await env.DB.batch([env.DB.prepare("UPDATE applications SET submitted_at = ?, notes = 'n' WHERE id = ?").bind(t, id), env.DB.prepare("UPDATE application_events SET at = ? WHERE application_id = ?").bind(t, id)]); return id; };
  const cleared = async (id: number) => Boolean((await call(`/applications/${id}`)).body.app.cleared_at);
  it("clears rejected and quiet jobs, keeps the record, and leaves live ones alone", async () => {
    await ready(); await synced();
    const quiet = await old(46), recent = await old(44), kept = await old(90), busy = await old(90), answered = await old(90), no = await old(1);
    await call(`/applications/${kept}`, "PUT", { keep: true });
    await env.DB.prepare("INSERT INTO events (what, title, application_id, fixed, starts_at, ends_at, minutes, created_at, updated_at) VALUES ('interview', 'x', ?, 1, ?1 + 0, ?2, 30, 1, 1)".replace("?,", "?3,")).bind(Date.now() + DAY, Date.now() + DAY + HOUR, busy).run();
    for (const [id, app] of [["m1", answered], ["m2", quiet]] as const) await env.DB.prepare("INSERT INTO emails (id, thread_id, sender, subject, received_at, kind, application_id, body, created_at) VALUES (?, 't', 'x', 'Hi', ?, 'recruiter', ?, 'text', 1)").bind(id, Date.now() - (id === "m1" ? 3 : 50) * DAY, app).run();
    await call(`/applications/${no}/status`, "POST", { status: "rejected" });
    await cleanUp(env);
    expect(await Promise.all([quiet, recent, kept, busy, answered, no].map(cleared))).toEqual([true, false, false, false, false, true]);
    expect([await status(quiet), await status(no)]).toEqual(["stale", "rejected"]);
    const page = (await call(`/applications/${quiet}`)).body;
    expect(page.job).toMatchObject({ company: "Beta", description: null }); expect(page.app.notes).toBe(""); expect(page.emails[0]).toMatchObject({ body: null, subject: "" });
    expect((await call("/stats")).body.applications).toHaveLength(6);
    // It comes back if Alex says it is not over
    await call(`/applications/${quiet}/status`, "POST", { status: "interview" });
    expect(await cleared(quiet)).toBe(false); expect(await env.DB.prepare("SELECT again FROM emails WHERE id = 'm2'").first()).toEqual({ again: 1 });
  });
  it("waits until all email is read", async () => {
    await ready(); const id = await old(60); await cleanUp(env); expect(await cleared(id)).toBe(false);
  });
});

describe("jobs to decide on", () => {
  const dice = (jobs: object[]) => vi.stubGlobal("fetch", vi.fn(async (_u: any, init: any) => {
    const m = JSON.parse(init.body);
    if (m.method === "tools/call") return new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: JSON.stringify({ data: jobs }) }] } })}\n\n`, { headers: { "Content-Type": "text/event-stream" } });
    return m.id ? Response.json({ jsonrpc: "2.0", id: m.id, result: {} }, { headers: { "Mcp-Session-Id": "s" } }) : new Response(null, { status: 202 });
  }));
  const source = (kind: string) => env.DB.prepare("INSERT INTO sources (kind, token, company, created_at) VALUES (?, 'search', ?, 0)").bind(kind, kind).run();
  it("lists Dice jobs once, and never closes them for missing from a search", async () => {
    await ready(); await source("dice"); await job({ title: "Developer", fingerprint: "beta|developer" });
    const d = (guid: string, title: string, companyName: string) => ({ guid, title, companyName, jobLocation: { displayName: "Chicago, IL" }, summary: "Short", detailsPageUrl: `https://www.dice.com/job-detail/${guid}` });
    dice([d("1", "Developer", "Beta"), d("2", "Senior Developer", "Gamma"), d("3", "Nurse", "Delta")]); await discover(env);
    dice([d("4", "Lead Developer", "Eps")]); await discover(env);
    const found = (await call("/jobs")).body.filter((j: any) => j.kind === "dice");
    expect(found.map((j: any) => [j.company, j.status])).toEqual(expect.arrayContaining([["Gamma", "needs_description"], ["Eps", "needs_description"]])); expect(found).toHaveLength(2);
  });
  it("reads Remotive, but not more often than it asks for", async () => {
    await ready(); await source("remotive"); const r = (id: number, where: string) => ({ id, url: `https://remotive.com/${id}`, title: `Developer ${id}`, company_name: "Gamma", candidate_required_location: where, description: "<p>C#</p>" });
    web({ "remotive.com": { jobs: [r(1, "USA"), r(2, "Germany"), r(3, "Worldwide")] } }); await discover(env); await discover(env);
    expect(fetch).toHaveBeenCalledTimes(1); expect((await call("/jobs")).body.map((j: any) => j.title).sort()).toEqual(["Developer 1", "Developer 3"]);
  });
  it("moves a job from the list to the applications", async () => {
    await ready(); const id = await job();
    await call(`/jobs/${id}/save`, "POST", { on: true }); expect((await call("/jobs")).body[0].status).toBe("saved");
    const { body } = await call(`/jobs/${id}/applied`, "POST", {}); expect(await call(`/jobs/${id}/applied`, "POST", {})).toMatchObject({ body: { id: body.id } });
    expect((await call("/jobs")).body).toEqual([]); expect((await call(`/applications/${body.id}`)).body.history).toHaveLength(1);
  });
  it("finds the description of a job that was only seen in email, and lists its requirements", async () => {
    await ready(); const app = await applied({ kind: "email", external_id: "x", title: "Developer", description: null, assessment: null, score: null });
    await queueLeads(env); web({ "boards-api.greenhouse.io": { jobs: [{ id: 5, title: "Developer", absolute_url: "https://job-boards.greenhouse.io/beta/jobs/5", content: "We need SQL" }] } });
    expect((await answerNext({ urls: ["https://job-boards.greenhouse.io/beta/jobs/5"] })).problem).toBeNull();
    const { row } = await answerNext({ summary: "s", requirements: [{ requirement: "SQL", importance: "must", met: "yes", evidence: "SQL" }], concerns: [], preferenceConflicts: [] }); expect(row.kind).toBe("score");
    expect((await call(`/applications/${app}`)).body.job).toMatchObject({ status: "applying", description: "We need SQL", assessment: { requirements: [{ requirement: "SQL", met: "yes" }] } });
  });
  it("marks a LinkedIn profile from a search as only possible, and refuses other people's", async () => {
    await connected(); const app = await applied({ company: "Gamma" }); google([{ id: "a1", thread: "t", ago: 0, from: "Robin Vale <r@g.example>", subject: "Hello", text: "Gamma here" }]);
    await readMail(env); await answerNext({ readings: [got({ emailId: "a1", applicationId: app, evidence: "Gamma here", people: [{ name: "Robin Vale", title: "", email: "", phone: "", linkedin: "" }] })] });
    const { row } = await answerNext({ urls: ["https://www.linkedin.com/in/someone-else", "https://linkedin.com/in/robin-vale-99?x=1", "https://evil.example/in/robin-vale"] }); expect(JSON.parse(row.input).person.name).toBe("Robin Vale");
    expect((await call(`/applications/${app}`)).body.people).toMatchObject([{ linkedin: "https://www.linkedin.com/in/robin-vale-99", linkedin_sure: 0 }]);
  });
});
