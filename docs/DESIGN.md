# Design, limits and costs

## Why this architecture

The website already runs on Cloudflare Workers, so the agent does too: one bill, one login, one place to look. It is a separate Worker because this data needs its own database, keys and schedule. The website's private section asks for the PIN, then passes `/private/jobs/` on through a binding that no public address reaches.

GitHub Actions only tests and deploys. It is not the scheduler: its timers can start late, and it would need access to personal data.

## Costs

| | Per month |
| --- | --- |
| Cloudflare Workers Paid, with D1 and R2 | $5 |
| GitHub Actions within the included minutes | $0 |
| Scheduled Claude task | Uses the Claude subscription's limits |

Settings can switch to the paid Claude API instead, with a monthly limit.

## Email

- Every 15 minutes the Worker collects job email, received and sent, and anything else in a conversation it already follows. The first pass goes back two months. The hourly Claude task reads it.
- An application is added only when the email itself shows it was sent and names the company. Anything less clear becomes a question.
- An email waits for a reply if the sender expects one and nothing was sent since, in that conversation or about that job. Employers often switch between conversations and addresses, so the conversation alone is not enough.
- The text of an email is kept only if it belongs to an application. Sent mail that turns out not to be about a job leaves only its ID.
- Gmail access is read only, so nothing is ever sent.

## Calendar

- A date counts only if Claude copies the sentence that gives it, and code finds that sentence in the email or its invitation.
- Interviews go at their time. Assessments go at the first free time in the hours set in Settings, from tomorrow on, at least a day before the deadline and not on a holiday if possible.
- Nothing is added if the calendar already has it: the same invitation, an entry at that time that names the company or a person there, or one that says it is an interview. An entry at the same time that names neither is a question.
- An entry the agent did not make is never changed. One it made can be moved or deleted, and stays that way unless the employer changes the date.
- It sees only the main calendar of the connected Google account.

## Clearing old jobs

After a rejection, or 45 days without an email or a change, the description, emails, people and notes of a job are deleted. The company, title, dates and outcome stay for the charts and to recognize repeats. Jobs with an open interview or deadline, offers, and jobs marked "Keep everything" stay. Gmail keeps the emails, and setting the job's status collects them again.

## Where jobs come from

| Site | How |
| --- | --- |
| Greenhouse, Lever, Ashby, SmartRecruiters, Recruitee | Their public job feeds, employer by employer |
| Workday | The employer's own job page, where robots.txt allows it |
| Dice | Its search service for AI agents. It gives short summaries, so Claude looks for the full post on the employer's site. |
| Remotive | Its public feed, at most four times a day |
| LinkedIn, Indeed, ZipRecruiter, Glassdoor and others | Only their job alert emails and links pasted by hand. The agent never opens these sites. |

LinkedIn profiles of people are taken from emails or from ordinary web search results, never from LinkedIn itself. One from a search is marked as a possible match.

## Rules the code enforces

- **Nothing is made up.** Names, dates and quotes from Claude must be in the email, and claims about fit must be in the profile. Code checks both.
- **It never applies or replies.** There is no code for either.
- **Everything is logged.** The audit log can't be edited or deleted, by database trigger.

## Status of an application

`submitted > assessment > interview > offer`, or `rejected`, `withdrawn`, or `stale` after 45 quiet days. `unverified` is left from the version that filled in forms.
