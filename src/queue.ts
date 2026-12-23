import type { z } from "zod";
import type { Env } from "./env";
import { now } from "./util";

/** One kind of work for Claude: what to ask, what an answer looks like, and what to do with it */
export interface Work<S extends z.ZodType = z.ZodType> {
  instructions: string;
  schema: S;
  /** Throws RejectedAnswer to have Claude correct it */
  apply(env: Env, ref: string, answer: z.infer<S>, input: Record<string, unknown>): Promise<void>;
}
export class RejectedAnswer extends Error {}

/** Adds work to the queue, unless the same work is already in it */
export async function think(env: Env, kind: string, ref: string | number, input: Record<string, unknown>) {
  await env.DB.prepare("INSERT INTO thinking (kind, ref, input, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING")
    .bind(kind, String(ref), JSON.stringify(input), now()).run();
}
