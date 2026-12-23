export const now = () => Date.now();
export const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

/** Lower case, no punctuation, single spaces: for comparing names and questions */
export const norm = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9+#]+/g, " ").trim();

export const fingerprint = (company: string, title: string) =>
  `${norm(company).replace(/\b(inc|llc|ltd|corp|corporation|co)\b/g, "").replace(/\s+/g, " ").trim()}|${norm(title)}`;

/** Start of today, in the owner's time zone */
export function startOfDay(tz: string, at = now()): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", hour: "numeric", minute: "numeric", second: "numeric",
  }).formatToParts(at).map((p) => [p.type, Number(p.value)]));
  return Math.floor(at / 1000) * 1000 - ((parts.hour! * 60 + parts.minute!) * 60 + parts.second!) * 1000;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", ndash: "–", mdash: "—", bull: "•", hellip: "…" };
export const decodeEntities = (s: string) => s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, code: string) => {
  if (code[0] !== "#") return ENTITIES[code.toLowerCase()] ?? whole;
  const n = code[1]?.toLowerCase() === "x" ? parseInt(code.slice(2), 16) : Number(code.slice(1));
  return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : "";
});

export const htmlToText = (html: string) => decodeEntities(
  html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "").replace(/<li\b[^>]*>/gi, "\n- ").replace(/<(br|\/p|\/div|\/h\d|\/ul|\/ol|\/tr)\b[^>]*>/gi, "\n").replace(/<[^>]+>/g, " "),
).replace(/[ \t\u00a0]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();

/** Is this quote really in the text? Ignores case, spacing and punctuation. */
export const quoted = (quote: string, source: string) => {
  const q = norm(quote);
  return q.length > 1 && ` ${norm(source)} `.includes(` ${q} `);
};

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

export async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, headers: { Accept: "application/json", "User-Agent": "job-agent", ...init?.headers }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) { await res.body?.cancel(); throw new Error(`${new URL(url).hostname} answered ${res.status}`); }
  return res.json<T>();
}
