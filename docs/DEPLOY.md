# Deploying to Cloudflare

What has to exist in the Cloudflare account, and in what order. [SETUP.md](SETUP.md) has the same work as dashboard steps, plus Gmail and the scheduled Claude task.

This repository is public. Never commit the account ID, tokens, the PIN, or anything from the database.

## What it uses

| Kind | Name | Binding | Made by |
| --- | --- | --- | --- |
| Worker | `job-agent` | | `wrangler deploy` |
| D1 database | `job-agent` | `DB` | `scripts/configure.mjs` |
| R2 bucket, no public access | `job-agent-files` | `FILES` | `scripts/configure.mjs` |
| Browser Run | | `BROWSER` | `wrangler deploy` |
| Static files | `dist/` | `ASSETS` | `wrangler deploy` |
| Routes on zone `alexanderk.dev` | `alexanderk.dev/jobs`, `alexanderk.dev/jobs/*` | | `wrangler deploy` |
| Cron | `* * * * *` | | `wrangler deploy` |
| Entrypoint `Dashboard`, for the website only | | `JOB_AGENT` in `alexanderk-dev` | the website's deploy |

It needs the Workers Paid plan. The routes only serve `/jobs/agent/`, for the scheduled Claude task, and redirect everything else to `/private/jobs/`. DNS needs no change. The `workers.dev` address and preview addresses are off, and should stay off.

R2 has to be turned on once for the account in the Cloudflare dashboard before a bucket can be made.

## Secrets

| Name | Needed for | Without it |
| --- | --- | --- |
| `AGENT_KEY` (32 characters or more) | The scheduled Claude task | The task is refused |
| `MASTER_KEY` (32 random bytes, base64) | Storing the Gmail token | Gmail can't be connected |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Gmail | Gmail can't be connected |
| `ANTHROPIC_API_KEY` | The paid Claude API, which is off by default | Nothing changes |

Set them as Worker secrets, never as `vars` in `wrangler.jsonc`. Never set `DEV_LOGIN` on the deployed Worker.

## Order

1. Deploy this Worker before the website: the website's binding needs the `Dashboard` entrypoint to exist.
2. Give GitHub Actions the secret `CLOUDFLARE_API_TOKEN` first, then the variable `CLOUDFLARE_ACCOUNT_ID`. The variable is what switches deployment on. SETUP.md lists the token's permissions.
3. Run the "Test and deploy" workflow on `main`. The deploy job runs `npm run deploy`, which:
   1. creates the database and the bucket if they are missing, and writes the database ID into its own copy of `wrangler.jsonc`
   2. builds the dashboard
   3. applies `migrations/` to the live database
   4. deploys the Worker with its routes and cron
4. Set the Worker secrets. They survive later deploys.

To deploy from a computer instead, run `npm ci && npm run deploy` with the same two values in the environment. That writes the real database ID into `wrangler.jsonc`: don't commit it.

## Check it

- Locked, `https://alexanderk.dev/private/jobs/` asks for the PIN, and `/private/jobs/api/overview` answers 401.
- `https://alexanderk.dev/jobs/` redirects to `/private/jobs/`.
- `https://alexanderk.dev/` still shows the website.
- With the PIN, the dashboard opens and Settings shows the agent off and in test mode.
- Calling `/jobs/agent/work` without the key is refused.
- The database has the tables from `migrations/0001_init.sql`, and the Worker's cron events show a successful run each minute. While the agent is off, a run does nothing visible in the database.

Leave the agent off and in test mode. Turning on real submissions is the owner's choice, made in the dashboard.

## Undo

Delete the Worker `job-agent` to take the dashboard offline: its routes and cron go with it, and the rest of the website keeps working. Take the `JOB_AGENT` binding out of the website first, or its next deploy fails. The database and bucket stay until they are deleted separately.
