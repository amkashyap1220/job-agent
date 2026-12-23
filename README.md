# Job agent

A private agent that finds jobs, scores them against my resume, prepares applications, fills in the forms I approve, and reads employer email. The dashboard is at [alexanderk.dev/private/jobs](https://alexanderk.dev/private/jobs/).

This repository holds code only. Resumes, applications, email summaries and keys live in Cloudflare, never here.

## How it works

```
alexanderk.dev/private/jobs (the website asks for the PIN)
        │
      Worker ──────── D1 (data), R2 (resumes, pictures of forms)
        │                │
   every minute     Browser Run (fills in forms)
        │
   work queue ◄── hourly scheduled Claude task: scores jobs, writes answers, reads email
```

- **The Worker** runs the schedule, reads career sites and Gmail, fills in forms, and checks everything Claude sends back.
- **Claude** only answers questions put to it. It can't change data, open sites or send anything. By default a scheduled Claude task does this on a Claude subscription. Settings can switch to the paid Claude API instead, with a monthly limit.

| Folder | What's in it |
| --- | --- |
| `src/` | The Worker: who gets in, API, job sources, scoring, answers, workflow, forms, email, schedule |
| `web/` | The dashboard (Svelte) |
| `agent/` | The prompt for the scheduled Claude task |
| `migrations/` | The database |
| `test/` | Tests: the Worker in Cloudflare's runtime, and form filling in a real Chrome |
| `docs/` | [Deployment](docs/DEPLOY.md), [setup](docs/SETUP.md) and [design, limits and costs](docs/DESIGN.md) |

## Work on it

```sh
npm install
cp .dev.vars.example .dev.vars   # then fill it in
npm run migrate:local
npm run dev                      # http://localhost:8787/private/jobs/
npm test && npm run typecheck
```

Pushing to `main` runs the tests and then deploys.
