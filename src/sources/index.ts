/**
 * Career sites the agent can read. Greenhouse, Lever, Ashby, SmartRecruiters
 * and Recruitee publish job feeds for this purpose. Workday has no public
 * feed: the agent reads the data behind the employer's own job page, and only
 * if that site's robots.txt allows it.
 * Dice offers its search to AI agents, and Remotive has a public feed.
 * LinkedIn, Indeed, ZipRecruiter and Glassdoor are deliberately not here:
 * their terms forbid bots. Their jobs come in through job alert emails.
 */
import type { Settings } from "../schema";
import { DAY, decodeEntities, getJson, HOUR, htmlToText, now } from "../util";
import { diceJobs } from "./dice";

export type SourceKind = "greenhouse" | "lever" | "ashby" | "smartrecruiters" | "recruitee" | "workday" | "dice" | "remotive";
/** Sites with jobs of many employers. Each search shows only part of the list, so a missing job is not a closed one. */
export const SITEWIDE: SourceKind[] = ["dice", "remotive"];
export interface FoundJob {
  externalId: string; title: string; location: string; url: string;
  remote: boolean | null; salaryMin: number | null; salaryMax: number | null;
  /** null: fetch it later with describe() */
  description: string | null;
  company?: string;
  /** The description is only a summary, too short to judge by */
  lead?: boolean;
}
interface Source {
  /** Read at most this often */
  every?: number;
  list(token: string, settings: Settings): Promise<FoundJob[]>;
  describe?(token: string, externalId: string): Promise<string>;
  /** One job by its ID, for sites whose list is too long to read whole */
  one?(token: string, jobId: string): Promise<FoundJob>;
}

const enc = encodeURIComponent;
const base = { remote: null, salaryMin: null, salaryMax: null, description: null };
const remoteIn = (s: string) => (/\bremote\b/i.test(s) ? true : null);

/** Yearly pay only. Anything hourly or unclear is left unknown rather than guessed. */
export function yearlyPay(min: unknown, max: unknown, unit = "year", currency = "USD"): { salaryMin: number | null; salaryMax: number | null } {
  const lo = Number(min) || null, hi = Number(max) || null;
  if (!/year|annual/i.test(unit) || currency !== "USD" || (hi ?? lo ?? 0) < 10_000) return { salaryMin: null, salaryMax: null };
  return { salaryMin: lo, salaryMax: hi };
}

interface GhJob { id: number; title: string; absolute_url: string; location?: { name?: string }; content?: string }
interface LeverJob { id: string; text: string; hostedUrl: string; categories?: { location?: string; allLocations?: string[] }; workplaceType?: string; descriptionPlain?: string; additionalPlain?: string; lists?: { text: string; content: string }[]; salaryRange?: { min?: number; max?: number; interval?: string; currency?: string } }
interface AshbyPay { compensationType?: string; interval?: string; currencyCode?: string; minValue?: number; maxValue?: number }
interface AshbyJob { id: string; title: string; jobUrl: string; location?: string; secondaryLocations?: { location?: string }[]; isRemote?: boolean | null; isListed?: boolean; descriptionPlain?: string; descriptionHtml?: string; compensation?: { summaryComponents?: AshbyPay[] } }
interface SrJob { id: string; name: string; location?: { city?: string; region?: string; country?: string; remote?: boolean } }
interface RecruiteeJob { id: number; title: string; careers_url: string; location?: string; remote?: boolean; description?: string; requirements?: string }
interface WdJob { title: string; externalPath: string; locationsText?: string }

interface RemotiveJob { id: number; url: string; title: string; company_name: string; candidate_required_location?: string; description?: string }
/** Remotive lists where a remote worker may live */
const OPEN_TO_US = /world|anywhere|global|\busa?\b|u\.s\.|united states|america/i;

/** Workday tokens look like "tenant.wd5/Site" */
function workday(token: string) {
  const [host, site] = token.split("/") as [string, string];
  const tenant = host.split(".")[0]!;
  return { origin: `https://${host}.myworkdayjobs.com`, site, path: `/wday/cxs/${enc(tenant)}/${enc(site)}` };
}

export const SOURCES: Record<SourceKind, Source> = {
  greenhouse: {
    async list(token) {
      const { jobs } = await getJson<{ jobs: GhJob[] }>(`https://boards-api.greenhouse.io/v1/boards/${enc(token)}/jobs?content=true`);
      return jobs.map((j) => ({ ...base, externalId: `${token}/${j.id}`, title: j.title.trim(), location: j.location?.name ?? "", url: j.absolute_url, remote: remoteIn(j.location?.name ?? ""), description: htmlToText(decodeEntities(j.content ?? "")) }));
    },
  },
  lever: {
    async list(token) {
      const jobs = await getJson<LeverJob[]>(`https://api.lever.co/v0/postings/${enc(token)}?mode=json`);
      return jobs.map((j) => ({
        externalId: `${token}/${j.id}`, title: j.text.trim(), location: (j.categories?.allLocations ?? [j.categories?.location ?? ""]).join("; "), url: j.hostedUrl,
        remote: j.workplaceType === "remote" ? true : j.workplaceType === "on-site" || j.workplaceType === "hybrid" ? false : null,
        ...yearlyPay(j.salaryRange?.min, j.salaryRange?.max, j.salaryRange?.interval ?? "", j.salaryRange?.currency),
        description: [j.descriptionPlain, ...(j.lists ?? []).map((l) => `${l.text}\n${htmlToText(l.content)}`), j.additionalPlain].filter(Boolean).join("\n\n"),
      }));
    },
  },
  ashby: {
    async list(token) {
      const { jobs } = await getJson<{ jobs: AshbyJob[] }>(`https://api.ashbyhq.com/posting-api/job-board/${enc(token)}?includeCompensation=true`);
      return jobs.filter((j) => j.isListed !== false).map((j) => {
        const pay = j.compensation?.summaryComponents?.find((c) => c.compensationType === "Salary");
        return {
          externalId: `${token}/${j.id}`, title: j.title.trim(), location: [j.location, ...(j.secondaryLocations ?? []).map((l) => l.location)].filter(Boolean).join("; "), url: j.jobUrl,
          remote: j.isRemote ?? null, ...yearlyPay(pay?.minValue, pay?.maxValue, pay?.interval ?? "", pay?.currencyCode),
          description: j.descriptionPlain ?? htmlToText(j.descriptionHtml ?? ""),
        };
      });
    },
  },
  smartrecruiters: {
    async list(token) {
      const out: FoundJob[] = [];
      for (let offset = 0; offset < 1000; offset += 100) {
        const page = await getJson<{ totalFound: number; content: SrJob[] }>(`https://api.smartrecruiters.com/v1/companies/${enc(token)}/postings?limit=100&offset=${offset}`);
        out.push(...page.content.map((j) => ({ ...base, externalId: `${token}/${j.id}`, title: j.name.trim(), location: [j.location?.city, j.location?.region, j.location?.country?.toUpperCase()].filter(Boolean).join(", "), url: `https://jobs.smartrecruiters.com/${enc(token)}/${j.id}`, remote: j.location?.remote ?? null })));
        if (out.length >= page.totalFound || !page.content.length) break;
      }
      return out;
    },
    async describe(token, externalId) {
      const { jobAd } = await getJson<{ jobAd?: { sections?: Record<string, { title?: string; text?: string }> } }>(`https://api.smartrecruiters.com/v1/companies/${enc(token)}/postings/${enc(externalId.split("/").pop()!)}`);
      return Object.values(jobAd?.sections ?? {}).filter((s) => s.text).map((s) => `${s.title ?? ""}\n${htmlToText(s.text!)}`).join("\n\n");
    },
  },
  recruitee: {
    async list(token) {
      const { offers } = await getJson<{ offers: RecruiteeJob[] }>(`https://${enc(token)}.recruitee.com/api/offers/`);
      return offers.map((j) => ({ ...base, externalId: `${token}/${j.id}`, title: j.title.trim(), location: j.location ?? "", url: j.careers_url, remote: j.remote ?? null, description: htmlToText(`${j.description ?? ""}\n${j.requirements ?? ""}`) }));
    },
  },
  workday: {
    async list(token, settings) {
      const w = workday(token), found = new Map<string, FoundJob>();
      await mustAllow(w.origin, `${w.path}/jobs`);
      for (const title of settings.titles) {
        for (let offset = 0; offset < 100; offset += 20) {
          const page = await getJson<{ total: number; jobPostings: WdJob[] }>(`${w.origin}${w.path}/jobs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ limit: 20, offset, searchText: title, appliedFacets: {} }) });
          for (const j of page.jobPostings) {
            if (j.externalPath) found.set(j.externalPath, { ...base, externalId: `${token}${j.externalPath}`, title: j.title.trim(), location: j.locationsText ?? "", url: `${w.origin}/${w.site}${j.externalPath}`, remote: remoteIn(j.locationsText ?? "") });
          }
          if (page.jobPostings.length < 20) break;
        }
      }
      return [...found.values()];
    },
    async describe(token, externalId) {
      const w = workday(token), path = `${w.path}${externalId.slice(token.length)}`;
      await mustAllow(w.origin, path);
      const { jobPostingInfo: i } = await getJson<{ jobPostingInfo: { jobDescription: string } }>(`${w.origin}${path}`);
      return htmlToText(i.jobDescription);
    },
    async one(token, jobId) {
      const w = workday(token), path = `${w.path}/${jobId.split("/").map(enc).join("/")}`;
      await mustAllow(w.origin, path);
      const { jobPostingInfo: i } = await getJson<{ jobPostingInfo: { title: string; jobDescription: string; location?: string; externalUrl?: string } }>(`${w.origin}${path}`);
      // Workday's own address for the job, so the same job found another way has the same ID
      const id = (i.externalUrl && parseBoardUrl(i.externalUrl)?.jobId) || jobId;
      return { ...base, externalId: `${token}/${id}`, title: i.title.trim(), location: i.location ?? "", url: `${w.origin}/${w.site}/${id}`, remote: remoteIn(i.location ?? ""), description: htmlToText(i.jobDescription) };
    },
  },
  dice: { list: (_token, settings) => diceJobs(settings) },
  remotive: {
    every: 6 * HOUR,   // Remotive asks for at most four calls a day
    async list() {
      const { jobs } = await getJson<{ jobs: RemotiveJob[] }>("https://remotive.com/api/remote-jobs");
      return jobs.filter((j) => !j.candidate_required_location || OPEN_TO_US.test(j.candidate_required_location))
        .map((j) => ({ ...base, externalId: String(j.id), title: j.title.trim(), company: j.company_name.trim(), location: `Remote, ${j.candidate_required_location || "anywhere"}`, url: j.url, remote: true, description: htmlToText(j.description ?? "") || null }));
    },
  },
};

const slug = /^[\w.-]{1,80}$/;
export interface Board { kind: SourceKind; token: string; jobId?: string }

/** Recognizes a career site, and the job if the address is for one */
export function parseBoardUrl(address: string): Board | null {
  let u: URL;
  try { u = new URL(address.trim()); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.toLowerCase();
  const parts = u.pathname.split("/").filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch { return ""; } });
  const board = (kind: SourceKind, token: string | null | undefined, jobId?: string | null): Board | null => (token && slug.test(token) ? { kind, token, ...(jobId ? { jobId } : {}) } : null);

  if (/^(job-boards|boards)(\.eu)?\.greenhouse\.io$/.test(host)) {
    if (parts[0] === "embed") return board("greenhouse", u.searchParams.get("for"), u.searchParams.get("token"));
    return board("greenhouse", parts[0], parts[1] === "jobs" ? parts[2] : null);
  }
  if (host === "jobs.lever.co") return board("lever", parts[0], parts[1]);
  if (host === "jobs.ashbyhq.com") return board("ashby", parts[0], parts[1]);
  if (host === "jobs.smartrecruiters.com" || host === "careers.smartrecruiters.com") return board("smartrecruiters", parts[0], parts[1]?.match(/^\d+/)?.[0]);
  const rec = host.match(/^([\w-]+)\.recruitee\.com$/);
  if (rec) return board("recruitee", rec[1]);
  const wd = host.match(/^([\w-]+\.wd\d+)\.myworkdayjobs\.com$/);
  if (wd) {
    const at = parts.findIndex((p) => !/^[a-z]{2}-[A-Z]{2}$/.test(p)), site = parts[at], rest = parts.slice(at + 1);
    if (!site || !slug.test(site)) return null;
    const cut = rest.findIndex((p) => p === "apply" || p === "login"), path = cut < 0 ? rest : rest.slice(0, cut);
    const jobId = /^(job|details)$/.test(path[0] ?? "") && path.length > 1 ? ["job", ...path.slice(1)].join("/") : null;
    return { kind: "workday", token: `${wd[1]}/${site}`, ...(jobId ? { jobId } : {}) };
  }
  return null;
}

export const BOARD_SITES = ["boards.greenhouse.io", "job-boards.greenhouse.io", "jobs.lever.co", "jobs.ashbyhq.com", "jobs.smartrecruiters.com", "myworkdayjobs.com"];

/** Does robots.txt let every robot read this path? The longest matching rule wins, and Allow wins a tie. */
export function robotsAllow(robots: string, path: string): boolean {
  let forAll = false, lastWasAgent = false, best = -1, allowed = true;
  for (const line of robots.split(/\r?\n/)) {
    const m = line.replace(/#.*/, "").match(/^\s*([\w-]+)\s*:\s*(.*?)\s*$/);
    if (!m) continue;
    const field = m[1]!.toLowerCase(), value = m[2]!;
    if (field === "user-agent") {
      forAll = value === "*" || (lastWasAgent && forAll);
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!forAll || !value || (field !== "allow" && field !== "disallow")) continue;
    const rule = new RegExp("^" + value.replace(/[.+?^{}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\$(?!$)/g, "\\$"));
    if (rule.test(path) && (value.length > best || (value.length === best && field === "allow"))) { best = value.length; allowed = field === "allow"; }
  }
  return allowed;
}

const robotsCache = new Map<string, { at: number; text: string }>();
export async function mustAllow(origin: string, path: string) {
  let hit = robotsCache.get(origin);
  if (!hit || hit.at < now() - DAY) {
    const res = await fetch(`${origin}/robots.txt`, { headers: { "User-Agent": "job-agent" }, signal: AbortSignal.timeout(15_000) });
    // No file means no rules; any other failure means we don't know, so stay out
    if (!res.ok && res.status !== 404) throw new Error(`Could not read robots.txt (${res.status})`);
    hit = { at: now(), text: res.ok ? await res.text() : "" };
    robotsCache.set(origin, hit);
  }
  if (!robotsAllow(hit.text, path)) throw new Error("This site's robots.txt does not allow automated reading");
}
