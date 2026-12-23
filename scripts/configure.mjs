// Run before a deploy: makes sure the database and the file store exist, and
// writes the database's ID into wrangler.jsonc. Safe to run again and again.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const PLACEHOLDER = "00000000-0000-0000-0000-000000000000";
const wrangler = (...args) => execFileSync("npx", ["wrangler", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, WRANGLER_HIDE_BANNER: "true" } });
const databases = () => JSON.parse(wrangler("d1", "list", "--json").replace(/^[^[]*/, ""));

let db = databases().find((d) => d.name === "job-agent");
if (!db) { wrangler("d1", "create", "job-agent"); db = databases().find((d) => d.name === "job-agent"); }
if (!db) throw new Error("The database could not be created");

if (!wrangler("r2", "bucket", "list").includes("job-agent-files")) wrangler("r2", "bucket", "create", "job-agent-files");

const config = readFileSync("wrangler.jsonc", "utf8");
writeFileSync("wrangler.jsonc", config.replace(PLACEHOLDER, db.uuid));
console.log("Database and file store are ready");
