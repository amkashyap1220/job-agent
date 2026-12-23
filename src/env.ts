export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  ASSETS: Fetcher;
  BROWSER: Fetcher;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  ALLOWED_EMAIL?: string;
  /** Client ID of the Access service token the scheduled Claude task uses */
  AGENT_CLIENT_ID?: string;
  MASTER_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Local development only: honored only on localhost (src/auth.ts) */
  DEV_LOGIN?: string;
}
