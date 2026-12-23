import { applyD1Migrations, reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, vi } from "vitest";

beforeEach(async () => {
  await reset();
  await applyD1Migrations((env as any).DB, (env as any).MIGRATIONS);
  // No test may reach the internet
  vi.stubGlobal("fetch", vi.fn(async (url: any) => { throw new Error(`Unexpected request to ${url.url ?? url}`); }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
