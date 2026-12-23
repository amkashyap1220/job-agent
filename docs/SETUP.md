# Setup

Do steps 1 and 2 before the first deploy. Until step 1 is done the Worker answers "Not signed in" to everyone.

## 1. Login: Cloudflare Access

In [Cloudflare Zero Trust](https://one.dash.cloudflare.com/), add a self-hosted application:

- Two destinations: `alexanderk.dev/jobs` and `alexanderk.dev/jobs/*`
- Session length: 24 hours
- Policy "Me": action Allow, include Emails, your address
- Policy "Claude task": action Service Auth, include Service Token, the token from step 5

Note the application's **AUD tag** and your team domain (`https://<team>.cloudflareaccess.com`).

## 2. Deployment

In the GitHub repository, under Settings > Secrets and variables > Actions:

- Variable `CLOUDFLARE_ACCOUNT_ID`
- Secret `CLOUDFLARE_API_TOKEN`: a token limited to this account and the `alexanderk.dev` zone, with Workers Scripts edit, D1 edit, Workers R2 Storage edit, Browser Rendering edit, and Workers Routes edit

The next push to `main` creates the database and the file store, and deploys.

## 3. Worker secrets

Set each with `npx wrangler secret put NAME`, or in the Cloudflare dashboard:

| Name | Value |
| --- | --- |
| `ACCESS_TEAM_DOMAIN` | `https://<team>.cloudflareaccess.com` |
| `ACCESS_AUD` | The AUD tag from step 1 |
| `ALLOWED_EMAIL` | The one address that may sign in |
| `AGENT_CLIENT_ID` | The service token's client ID from step 5 |
| `MASTER_KEY` | `openssl rand -base64 32`. Encrypts the Gmail token. If it is lost, connect Gmail again. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | From step 4 |
| `ANTHROPIC_API_KEY` | Only if you switch to the paid API |

## 4. Gmail (optional)

In [Google Cloud](https://console.cloud.google.com/), create a project, turn on the Gmail API, and set up the Google Auth Platform. If Google offers the **Personal** mode, choose it: it only lets in the account that made the project, needs no review, and access doesn't expire after 7 days the way it does for an app in testing.

Create an OAuth client of type Web application with the redirect address `https://alexanderk.dev/jobs/api/gmail/callback`. Add the two values as Worker secrets, then press Connect Gmail in Settings.

## 5. The scheduled Claude task

1. In Zero Trust, create a service token named `claude-task`. Note its client ID and secret.
2. Give the Claude task's environment network access to `alexanderk.dev` only, and store the token as network secrets for that host: header `CF-Access-Client-Id` and header `CF-Access-Client-Secret`.
3. Create an hourly task with the prompt in `agent/PROMPT.md` and no connectors.

The token can only take queued work and send answers. It can't open the dashboard, change settings or approve anything.

## 6. First run

In the dashboard: upload your resume, wait for the Claude task to read it, check and confirm your profile, set job titles and locations, then turn the agent on. It starts in test mode, where it fills in forms and never sends them.
