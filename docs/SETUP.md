# Setup

## 1. Login: the website's PIN

The dashboard has no login of its own. The website's Worker, `alexanderk-dev`, checks the PIN and passes `/private/jobs/` on to this Worker's `Dashboard` entrypoint, which has no public address. That code and its two secrets are in the [website's repository](https://github.com/amkashyap1220/alexanderk.dev) (`worker/auth.js`).

Never add a route, a `workers.dev` address or a preview address that reaches `Dashboard`.

## 2. Deployment

In the GitHub repository, under Settings > Secrets and variables > Actions:

- Variable `CLOUDFLARE_ACCOUNT_ID`
- Secret `CLOUDFLARE_API_TOKEN`: a token limited to this account and the `alexanderk.dev` zone, with Workers Scripts edit, D1 edit, Workers R2 Storage edit, and Workers Routes edit

The next push to `main` creates the database and the file store, and deploys.

## 3. Worker secrets

Set each with `npx wrangler secret put NAME`, or in the Cloudflare dashboard:

| Name | Value |
| --- | --- |
| `AGENT_KEY` | `openssl rand -hex 32`. The scheduled Claude task sends it (step 5). |
| `MASTER_KEY` | `openssl rand -base64 32`. Encrypts the Google token. If it is lost, connect Google again. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | From step 4 |
| `ANTHROPIC_API_KEY` | Only if you switch to the paid API |

## 4. Gmail and Google Calendar

In [Google Cloud](https://console.cloud.google.com/), create a project, turn on the Gmail API and the Google Calendar API, and set up the Google Auth Platform. If Google offers the **Personal** mode, choose it: it only lets in the account that made the project, needs no review, and access doesn't expire after 7 days the way it does for an app in testing.

Create an OAuth client of type Web application with the redirect address `https://alexanderk.dev/private/jobs/api/gmail/callback`. Add the two values as Worker secrets, then press Connect Google in Settings and tick both boxes: reading Gmail, and events on your own calendars. The first pass goes back two months and adds the applications it finds. It keeps running while the job search is off. The hourly Claude task reads the emails, 10 at a time.

## 5. The scheduled Claude task

1. Set the Worker secret `AGENT_KEY`.
2. Give the Claude task's environment network access to `alexanderk.dev` only, and store the same value as a network secret for that host: header `X-Agent-Key`.
3. Create an hourly task with the prompt in `agent/PROMPT.md` and no connectors.

The key can only take queued work and send answers. It can't open the dashboard, or change settings.

## 6. First run

In the dashboard: upload your resume, wait for the Claude task to read it, check and confirm your profile, set job titles and locations, then turn on the job search. For LinkedIn, Indeed, ZipRecruiter and Glassdoor, turn on job alerts there, sent to the connected Gmail account.
