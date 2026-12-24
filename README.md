# Job tracker

A private agent that follows my job applications through my email, puts interviews and assessments on my calendar, shows it all in charts, and recommends jobs to apply to. It never applies and never writes to anyone. The dashboard is at [alexanderk.dev/private/jobs](https://alexanderk.dev/private/jobs/).

This repository holds code only. Resumes, applications, emails and keys live in Cloudflare, never here.

## How it works

```
alexanderk.dev/private/jobs (the website asks for the PIN)
        │
      Worker ──────── D1 (data), R2 (resumes)
        │
   every minute ───── Gmail (reads), Google Calendar (adds events), job sites (reads)
        │
   work queue ◄── hourly scheduled Claude task: reads email, scores jobs
```

- **The Worker** runs the schedule, reads job sites and Gmail, keeps the calendar up to date, and checks everything Claude sends back.
- **Claude** only answers questions put to it. It can't change data, open sites or send anything. By default a scheduled Claude task does this on a Claude subscription. Settings can switch to the paid Claude API instead, with a monthly limit.

| Folder | What's in it |
| --- | --- |
| `src/` | The Worker: who gets in, API, email, schedule, calendar, job sources, scoring, clearing old jobs |
| `web/` | The dashboard (Svelte) |
| `agent/` | The prompt for the scheduled Claude task |
| `migrations/` | The database |
| `test/` | Tests, in Cloudflare's runtime |
| `docs/` | [Deployment](docs/DEPLOY.md), [setup](docs/SETUP.md) and [design, limits and costs](docs/DESIGN.md) |

## Work on it

```sh
npm install
cp .dev.vars.example .dev.vars   # then fill it in
npm run migrate:local
npm run dev                      # http://localhost:8787/private/jobs/
npm test && npm run typecheck
```

Pushing to `main` runs the tests and then deploys. The earlier version, which filled in application forms, is at the tag `auto-apply`.
