# Design, limits and costs

## Why this architecture

The website already runs on Cloudflare Workers, so the agent does too: one bill, one login, one place to look. It is a separate Worker because this data needs its own database, keys and schedule. The website's private section asks for the PIN, then passes `/private/jobs/` on through a binding that no public address reaches.

GitHub Actions only tests and deploys. It is not the scheduler: its timers can start late, and it would need access to personal data.

## Costs

| | Per month |
| --- | --- |
| Cloudflare Workers Paid, with D1, R2 and 10 hours of browser time | $5 |
| GitHub Actions within the included minutes | $0 |
| Scheduled Claude task | Uses the Claude subscription's limits |
| Claude API instead, at 40 scores and 15 applications a day (estimate) | About $75 with Opus 5.6, about half with Sonnet 5.6 |

## What it can and can't do

| Site | Finds jobs | Fills in the form |
| --- | --- | --- |
| Greenhouse, Lever, Ashby, Recruitee | Yes | Yes |
| SmartRecruiters | Yes | No: it turns automated browsers away, so the agent prepares a link |
| Workday | Yes, where robots.txt allows it | Yes, after you press Create Account or Sign In |
| A company's own career page | Yes, when it leads to one of the sites above | As above |
| iCIMS | No | No: its terms forbid bots on icims.com and its subdomains, where employers' portals are |
| LinkedIn | Only from alert emails and links you paste | No: its rules forbid bots. Claude looks for the same job on the employer's own site, and the agent applies there |

- **Workday accounts.** Each employer has its own. Workday's account page is reported to have a field meant only for bots and a click check on its button, so the agent does not press that button. It opens a browser window with your email and a new password filled in, you press Create Account or Sign In, and the agent carries on. It opens the verification email's link itself, only when the link leads to that employer's own Workday site.
- **Workday's terms.** Its [site terms](https://www.workday.com/en-us/legal/site-terms.html) forbid applications that interact with its sites without written consent. They cover workday.com and pages that refer to them. Whether employers' career sites do is unclear, and each employer may have terms of its own.
- **The first Workday and the first Recruitee application wait for you.** Until one has gone through on that site, the agent fills in the form and shows you the picture before sending, whatever the approval setting.
- **A Workday test run leaves a draft.** Workday saves each page as it is filled in, so the employer's site keeps an unfinished application.
- It stops at any CAPTCHA, sign-in or security check and hands the job over. Browser Run always identifies itself as a bot, and the agent does nothing to hide that, so some employers will turn it away.
- Form filling is tested against copies of typical forms. Real forms vary, which is why it starts in test mode.
- Except on Workday, a half-filled form can't be resumed. The agent keeps the answers and fills in the form again from the start.

## Rules the code enforces

- **Nothing is made up.** Every claim from Claude needs words copied from the profile, and code checks they are there. Questions about identity, legal status, pay and consent never go to Claude.
- **Nothing is sent without permission.** `approved_at` is set only by you, or by the "Only ask when an answer is new" setting, which needs every answer to have been approved before.
- **Applications you send yourself count too.** The first Gmail pass goes back two months. An application is added only when the email itself shows you applied and names the company; anything less clear becomes a question.
- **Nothing is sent twice.** One application per job (a database constraint), a check for the same company and title, and `submit_intent_at`, which is saved before submit is pressed and never cleared once data may have left the browser.
- **Employers never get an automatic reply.** Gmail access is read only.
- **Everything is logged.** The audit log can't be edited or deleted, by database trigger.

## States of an application

`queued > preparing > thinking > needs_input > awaiting_approval > approved > submitting > submitted > assessment / interview / offer / rejected`

A Workday form goes round `queued > preparing > thinking / needs_input` until its last page, because each page shows its questions only once the one before is filled in.

Side exits: `sign_in` (you sign in to the employer's site), `filled` (test run, waiting for your yes), `manual` (you apply), `unverified` (submit was pressed, nothing confirmed it), `failed`, `withdrawn`.

## Not built yet

- Oracle Recruiting. Oracle's [terms](https://www.oracle.com/legal/terms/) forbid robots on "the Oracle Web sites", and its own [careers site](https://www.oracle.com/careers/terms-conditions/) is under them. Whether other employers' Oracle-hosted sites are is unclear, as with Workday. Employers can also turn on hCaptcha.
- SuccessFactors. SAP's website terms leave its cloud products out, and no rule against bots was found. It usually needs an account for each employer, and its form has to be seen before the agent can be taught to fill it in.
- SmartRecruiters. Its candidate terms don't mention bots, but its application pages are reported to sit behind DataDome, which blocks automated browsers. The agent does not work around that.
- iCIMS, for the reason in the table.
- Sending replies from the dashboard. Drafts are shown, and you send them from Gmail.
- Outlook, cover letter uploads, and choosing a resume per job.
