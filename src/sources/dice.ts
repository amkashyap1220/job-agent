/** Dice's own job search service for AI agents (an MCP server that needs no account) */
import type { Settings } from "../schema";
import { norm } from "../util";
import type { FoundJob } from "./index";

const SERVICE = "https://candidate.mcp.dice.com/mcp";
interface Reply { result?: { isError?: boolean; structuredContent?: unknown; content?: { type: string; text?: string }[] }; error?: { message?: string } }
interface DiceJob { guid?: string; id?: string; title?: string; companyName?: string; jobLocation?: { displayName?: string } | string | null; salary?: string | null; workplaceTypes?: string[] | null; isRemote?: boolean; summary?: string | null; detailsPageUrl?: string }

/** One MCP message. The answer comes as JSON, or as an event stream with the JSON in it. */
async function send(session: string | null, method: string, params: object, id?: number): Promise<{ session: string | null; reply: Reply | null }> {
  const res = await fetch(SERVICE, {
    method: "POST", signal: AbortSignal.timeout(30_000),
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "User-Agent": "job-agent", "MCP-Protocol-Version": "2025-06-18", ...(session ? { "Mcp-Session-Id": session } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", method, params, ...(id === undefined ? {} : { id }) }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Dice answered ${res.status}`);
  const found = id === undefined ? null : res.headers.get("Content-Type")?.includes("event-stream")
    ? text.split(/\r?\n\r?\n/).map((e) => e.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n")).filter(Boolean).map((d) => JSON.parse(d) as Reply & { id?: number }).find((m) => m.id === id) ?? null
    : JSON.parse(text) as Reply;
  return { session: res.headers.get("Mcp-Session-Id") ?? session, reply: found };
}

export async function diceJobs(s: Settings): Promise<FoundJob[]> {
  let { session } = await send(null, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "job-agent", version: "1" } }, 1);
  await send(session, "notifications/initialized", {});
  const places: Record<string, unknown>[] = [
    ...(s.remote === "remote_only" ? [] : s.locations.filter((l) => norm(l) !== "remote").slice(0, 4).map((location) => ({ location, radius: 30, radius_unit: "mi" }))),
    ...(s.remote === "any" && !s.locations.length ? [{}] : [{ workplace_types: ["Remote"] }]),
  ];
  const found = new Map<string, FoundJob>();
  let id = 1;
  for (const keyword of s.titles.slice(0, 8)) for (const place of places) {
    const { reply } = await send(session, "tools/call", { name: "search_jobs", arguments: { keyword, ...place, jobs_per_page: 50, posted_date: "SEVEN" } }, ++id);
    if (!reply || reply.error || reply.result?.isError) throw new Error(`Dice's search failed: ${reply?.error?.message ?? reply?.result?.content?.[0]?.text ?? "no answer"}`);
    const text = reply.result?.content?.find((c) => c.type === "text")?.text;
    const { data = [] } = (reply.result?.structuredContent ?? (text ? JSON.parse(text) : {})) as { data?: DiceJob[] };
    for (const j of data) {
      const key = j.guid ?? j.id;
      if (!key || !j.title || !j.companyName || !/^https:\/\/www\.dice\.com\//.test(j.detailsPageUrl ?? "")) continue;
      const remote = j.isRemote ?? (j.workplaceTypes?.length ? j.workplaceTypes.some((w) => /remote/i.test(w)) : null);
      const where = typeof j.jobLocation === "string" ? j.jobLocation : j.jobLocation?.displayName ?? "";
      found.set(key, { externalId: key, title: j.title.trim(), company: j.companyName.trim(), location: where || (remote ? "Remote" : ""), url: j.detailsPageUrl!, remote, salaryMin: null, salaryMax: null, description: j.summary?.trim() || null, lead: true });
    }
  }
  return [...found.values()];
}
