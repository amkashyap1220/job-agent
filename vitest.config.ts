import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        // The Worker, in Cloudflare's own runtime with a real local database
        plugins: [cloudflareTest(async () => ({
          main: "./src/index.ts",
          wrangler: { configPath: "./wrangler.jsonc" },
          miniflare: { bindings: { MIGRATIONS: await readD1Migrations("migrations"), ALLOWED_EMAIL: "alex@example.com", ACCESS_TEAM_DOMAIN: "https://team.example.com", ACCESS_AUD: "aud", AGENT_CLIENT_ID: "agent.access", MASTER_KEY: btoa("0123456789abcdef0123456789abcdef"), GOOGLE_CLIENT_ID: "gid", GOOGLE_CLIENT_SECRET: "gsecret" } },
        }))],
        test: { name: "worker", include: ["test/worker/**/*.test.ts"], setupFiles: ["test/worker/setup.ts"] },
      },
      // Form filling, in a real Chrome against copies of typical application forms
      { test: { name: "forms", include: ["test/forms/**/*.test.ts"], testTimeout: 60_000 } },
    ],
  },
});
