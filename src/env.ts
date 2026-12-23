export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  ASSETS: Fetcher;
  BROWSER: BrowserRun;
  /** The scheduled Claude task sends this in X-Agent-Key */
  AGENT_KEY?: string;
  MASTER_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** "yes" opens the dashboard on localhost, and only there (src/auth.ts) */
  DEV_LOGIN?: string;
}
