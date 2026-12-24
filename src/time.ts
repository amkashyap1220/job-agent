/** Dates in the time zone they were written in */
import { DAY, startOfDay } from "./util";

const parts = (tz: string, at: number) => Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" })
  .formatToParts(at).map((p) => [p.type, Number(p.value)])) as Record<"year" | "month" | "day" | "hour" | "minute" | "second", number>;
const offset = (tz: string, at: number) => { const p = parts(tz, at); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at / 1000) * 1000; };

/** "2027-01-05T11:30" on the clock of a time zone, as a moment. Null if either is not real. */
export function moment(local: string, tz: string): number | null {
  const m = local.trim().match(/^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::\d\d)?)?$/);
  if (!m) return null;
  const guess = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +(m[4] ?? 0), +(m[5] ?? 0));
  if (new Date(guess).getUTCDate() !== +m[3]!) return null;
  try { return guess - offset(tz, guess - offset(tz, guess)); } catch { return null; }
}
export const dateIn = (tz: string, at: number) => { const p = parts(tz, at); return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`; };

/** Federal holidays, on the day they fall */
export function holiday(date: string): boolean {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number], weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay(), week = Math.ceil(d / 7);
  if (["01-01", "06-19", "07-04", "11-11", "12-25"].includes(date.slice(5))) return true;
  if (weekday === 1) return (m === 1 && week === 3) || (m === 2 && week === 3) || (m === 5 && d > 24) || (m === 9 && week === 1) || (m === 10 && week === 2);
  return m === 11 && weekday === 4 && week === 4;
}

export interface Busy { start: number; end: number }
export interface Slots { now: number; opens: number | null; due: number; minutes: number; busy: Busy[]; busyDays: Set<string>; tz: string; weekday: { from: string; to: string }; weekend: { from: string; to: string } }
const PAD = 15 * 60_000, STEP = 30 * 60_000;

/** The first free time for something with a deadline: from tomorrow on, a day before the deadline if possible, and not on a holiday if possible */
export function pickSlot(o: Slots): Busy | null {
  const length = o.minutes * 60_000, free: Busy[] = [];
  for (let day = startOfDay(o.tz, o.now); day < o.due; day = startOfDay(o.tz, day + 1.25 * DAY)) {
    const date = dateIn(o.tz, day), weekday = new Date(`${date}T00:00Z`).getUTCDay(), h = weekday % 6 ? o.weekday : o.weekend;
    const to = moment(`${date}T${h.to}`, o.tz)!;
    for (let start = moment(`${date}T${h.from}`, o.tz)!; start + length <= to; start += STEP) {
      const end = start + length;
      if (start < Math.max(o.now + 2 * 3600_000, o.opens ?? 0) || end > o.due) continue;
      if (!o.busy.some((b) => b.start < end + PAD && b.end > start - PAD)) free.push({ start, end });
    }
  }
  const tomorrow = startOfDay(o.tz, startOfDay(o.tz, o.now) + 1.25 * DAY);
  const plain = (s: Busy) => { const d = dateIn(o.tz, s.start); return !holiday(d) && !o.busyDays.has(d); };
  const early = (s: Busy) => s.end <= o.due - DAY;
  return free.find((s) => s.start >= tomorrow && plain(s) && early(s)) ?? free.find((s) => plain(s) && s.start >= tomorrow) ?? free.find(plain) ?? free.find(early) ?? free[0] ?? null;
}
