/**
 * The optional Claude API route, used only when Settings > Thinking is "api".
 * It checks the monthly cap before each call and records the cost after.
 */
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";
import type { Env } from "./env";
import { MODELS, type Model, type Settings } from "./schema";
import { now } from "./util";

export class BudgetError extends Error {}

export async function spentThisMonth(env: Env): Promise<number> {
  const d = new Date();
  const row = await env.DB.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS usd FROM ai_usage WHERE at >= ?")
    .bind(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).first<{ usd: number }>();
  return row!.usd;
}

async function guard(env: Env, settings: Settings) {
  if (settings.thinking !== "api") throw new Error("The Claude API is switched off in Settings");
  if (!env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set");
  if ((await spentThisMonth(env)) >= settings.monthlyApiBudgetUsd) throw new BudgetError(`The monthly Claude API limit of $${settings.monthlyApiBudgetUsd} is reached`);
}

interface Usage { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null }
async function record(env: Env, purpose: string, model: Model, u: Usage, extraUsd = 0) {
  const p = MODELS[model], written = u.cache_creation_input_tokens ?? 0, read = u.cache_read_input_tokens ?? 0;
  const cost = (u.input_tokens * p.input + written * p.input * 1.25 + read * p.cacheRead + u.output_tokens * p.output) / 1e6 + extraUsd;
  await env.DB.prepare("INSERT INTO ai_usage (at, purpose, model, input_tokens, output_tokens, cost_usd) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(now(), purpose, model, u.input_tokens + written + read, u.output_tokens, cost).run();
}

async function ask(env: Env, settings: Settings, q: { purpose: string; system: string; content: Anthropic.Beta.BetaContentBlockParam[]; schema: z.ZodType }): Promise<unknown> {
  await guard(env, settings);
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const res = await client.beta.messages.parse({
    model: settings.apiModel,
    max_tokens: 16000,
    system: [{ type: "text", text: q.system, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: q.content }],
    output_config: { effort: "medium", format: betaZodOutputFormat(q.schema) },
    // If a safety check declines the request, the server retries on its default fallback model
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
  });
  await record(env, q.purpose, settings.apiModel, res.usage);
  if (res.stop_reason !== "end_turn" || res.parsed_output == null) throw new Error(`Claude returned no usable answer (${res.stop_reason})`);
  return res.parsed_output;
}

/** Web search limited to the given sites. Returns the addresses found, not Claude's words. */
async function searchUrls(env: Env, settings: Settings, query: string, domains?: string[]): Promise<string[]> {
  await guard(env, settings);
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const res = await client.messages.create({
    model: settings.apiModel,
    max_tokens: 4000,
    output_config: { effort: "low" },
    tools: [{ type: "web_search_20260318", name: "web_search", max_uses: 4, ...(domains ? { allowed_domains: domains } : { blocked_domains: ["linkedin.com", "indeed.com", "glassdoor.com", "ziprecruiter.com"] }), allowed_callers: ["direct"] }],
    messages: [{ role: "user", content: `Search the web for current job posts: ${query}. Then reply with only the word done.` }],
  });
  await record(env, "boards", settings.apiModel, res.usage, (res.usage.server_tool_use?.web_search_requests ?? 0) * 0.01);
  return res.content.flatMap((b) => (b.type === "web_search_tool_result" && Array.isArray(b.content) ? b.content.map((r) => r.url) : []));
}

export const ai = { ask, searchUrls };
