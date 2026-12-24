<script lang="ts">
  import Load from "../Load.svelte";
  import { act, ago, api, KIND, route, say } from "../lib.svelte";
  import { MODELS, type Settings } from "../../src/schema";
  interface D { settings: Settings; gmail: boolean; calendar: boolean; mail: { imported: boolean; found: number; unread: number }; gmailReady: boolean; webhook: boolean; apiKey: boolean; spent: number; sources: { id: number; kind: string; token: string; company: string; enabled: number; found_by: string; last_ok_at: number | null; last_error: string | null; jobs: number }[] }
  let s = $state<Settings>(null!), saved = $state(""), site = $state(""), company = $state(""), hook = $state("");
  const load = async () => { const [d, sources] = await Promise.all([api<Omit<D, "sources">>("/settings"), api<D["sources"]>("/sources")]); s = d.settings; saved = JSON.stringify(s); return { ...d, sources }; };
  const dirty = $derived(JSON.stringify(s) !== saved);
  const lines = (v: string) => v.split("\n").map((x) => x.trim()).filter(Boolean);
  const alerts = [["LinkedIn", "https://www.linkedin.com/jobs/"], ["Indeed", "https://www.indeed.com/"], ["ZipRecruiter", "https://www.ziprecruiter.com/"], ["Glassdoor", "https://www.glassdoor.com/Job/index.htm"]] as const;
  const g = route.now.query.get("gmail");
  if (g) { say(g === "connected" ? "Google is connected" : g, g !== "connected"); history.replaceState(null, "", "#/settings"); }
  const lists: [("titles" | "locations" | "excludeCompanies" | "excludeKeywords"), string, string][] = [["titles", "Job titles to look for", "Software Engineer\nApplication Developer"], ["locations", "Locations", "Chicago"], ["excludeCompanies", "Companies to skip, such as your current employer", ""], ["excludeKeywords", "Skip titles that contain", "Principal"]];
</script>
{#snippet num(name: string, key: "searchEveryHours" | "maxScoredPerDay" | "minScore" | "emailEveryMinutes" | "monthlyApiBudgetUsd", min: number, max: number)}
  <label><span>{name}</span><input type="number" required {min} {max} bind:value={s[key]}></label>
{/snippet}
<Load {load}>
  {#snippet children(d: D, refresh)}
    <form class="page" onsubmit={(e) => { e.preventDefault(); act(() => api("/settings", "PUT", $state.snapshot(s)), "Settings saved", refresh); }}>
      <section><h2>Job search</h2><label class="check"><input type="checkbox" bind:checked={s.agentEnabled}> Look for jobs to recommend</label>
        <label class="check"><input type="checkbox" bind:checked={s.findBoards}> Look for new career sites once a day</label>
        <div class="grid2">{@render num("Search for jobs every (hours)", "searchEveryHours", 1, 168)}{@render num("Most jobs to score per day", "maxScoredPerDay", 0, 500)}{@render num("Lowest score to recommend", "minScore", 0, 100)}</div></section>
      <section><h2>What to look for</h2><div class="grid2">{#each lists as [k, name, hint]}<label><span>{name}</span><textarea rows="4" placeholder={hint} value={s[k].join("\n")} oninput={(e) => (s[k] = lines(e.currentTarget.value))}></textarea></label>{/each}
        <label><span>Remote work</span><select bind:value={s.remote}><option value="remote_or_listed">Remote, or in my locations</option><option value="remote_only">Remote only</option><option value="any">Anywhere</option></select></label>
        <label><span>Lowest yearly pay (USD)</span><input type="number" min="0" step="1000" value={s.salaryMin} oninput={(e) => (s.salaryMin = e.currentTarget.value ? Number(e.currentTarget.value) : null)} placeholder="No minimum"></label></div>
        <p class="muted small">One per line. Jobs that don't state pay or location are kept.</p></section>
      <section><h2>Calendar</h2><label class="check"><input type="checkbox" bind:checked={s.calendarEnabled}> Put interviews and assessments on my Google Calendar</label>
        <p class="muted">When you can do an online assessment. The agent picks a free time in these hours, before the deadline, and skips holidays if it can.</p>
        <div class="grid2">{#each [["weekdayHours", "Monday to Friday"], ["weekendHours", "Weekend"]] as const as [k, name]}<fieldset><legend class="label">{name}</legend><div class="hours"><input type="time" required aria-label="{name} from" bind:value={s[k].from}><span>to</span><input type="time" required aria-label="{name} to" bind:value={s[k].to}></div></fieldset>{/each}</div></section>
      <section><h2>Claude</h2>
        <label><span>Who does the thinking</span><select bind:value={s.thinking}><option value="scheduled">Scheduled Claude task, on your Claude subscription</option><option value="api">Claude API, paid per use</option></select></label>
        {#if s.thinking === "api"}<div class="grid2"><label><span>Model</span><select bind:value={s.apiModel}>{#each Object.entries(MODELS) as [k, m]}<option value={k}>{m.name} (${m.input} in, ${m.output} out per million tokens)</option>{/each}</select></label>{@render num("Stop at this much per month (USD)", "monthlyApiBudgetUsd", 0, 1000)}</div><p class="muted small">Spent this month: ${d.spent.toFixed(2)}.{#if !d.apiKey} The ANTHROPIC_API_KEY secret is not set yet.{/if}</p>{/if}</section>
      <section><h2>Email and notifications</h2>
        <label class="check"><input type="checkbox" bind:checked={s.emailEnabled}> Read my email for applications, replies and dates</label>
        <div class="grid2">{@render num("Check email every (minutes)", "emailEveryMinutes", 5, 1440)}<label><span>Time zone</span><input bind:value={s.timezone}></label></div>
        <label class="check"><input type="checkbox" bind:checked={s.notify}> Notify me when something needs me</label></section>
      <div class="save"><button class="main" disabled={!dirty}>Save settings</button>{#if dirty}<span class="muted">You have unsaved changes</span>{/if}</div>
    </form>

    <section><h2>Google</h2>
      {const connect = () => act(async () => { location.href = (await api<{ url: string }>("/gmail/connect", "POST")).url; })}
      {#if d.gmail}<p>Gmail is connected, read only. The agent can't send, change or delete mail.</p>
        {#if d.mail.unread || !d.mail.imported}<p class="muted">{d.mail.found - d.mail.unread} of {d.mail.found} emails found so far are read. Claude reads them when its hourly task runs.</p>{/if}
        {#if d.calendar}<p>Your calendar is connected.</p>{:else}<p class="you">Your calendar is not connected yet. Connect again and tick both boxes on Google's page.</p>{/if}
        <div class="row">{#if !d.calendar}<button class="main" onclick={connect}>Connect the calendar</button>{/if}<button onclick={() => act(() => api("/gmail", "DELETE"), "Disconnected", refresh)}>Disconnect Google</button></div>
      {:else if d.gmailReady}<p>The agent reads your Gmail, received and sent, and can't send, change or delete mail. It adds events to your calendar and never changes your own.</p><div><button class="main" onclick={connect}>Connect Google</button></div>
      {:else}<p class="muted">The Google sign-in is not set up yet. See docs/SETUP.md in the repository.</p>{/if}</section>
    <section><h2>Job alerts</h2><p>LinkedIn, Indeed, ZipRecruiter and Glassdoor don't allow bots, but they email you jobs if you ask. Turn on alerts there for your titles, sent to the Gmail account connected above. The agent reads them and adds the jobs to <a href="#/jobs">Recommended jobs</a>.</p>
      <ul class="row">{#each alerts as [name, url]}<li><a class="btn" href={url} target="_blank" rel="noreferrer">{name}</a></li>{/each}</ul></section>
    <section><h2>Notification address</h2><p class="muted">A webhook from ntfy, Discord or Slack. Messages only say how many items need you.</p>
      {#if d.webhook}<div class="row"><span>Set</span><button onclick={() => act(() => api("/webhook", "DELETE"), "Removed", refresh)}>Remove</button></div>
      {:else}<form class="add" onsubmit={async (e) => { e.preventDefault(); if (await act(() => api("/webhook", "PUT", { address: hook }), "A test message was sent", refresh)) hook = ""; }}><input type="url" required aria-label="Webhook address" placeholder="https://" bind:value={hook}><button>Save and test</button></form>{/if}</section>
    <section><h2>Job sites</h2><p class="muted">Dice and Remotive are searched as a whole. For one employer, paste its career page, such as careers.company.com. The agent looks for the job system behind it and reads Greenhouse, Lever, Ashby, SmartRecruiters, Recruitee and Workday.</p>
      <form class="add three" onsubmit={async (e) => { e.preventDefault(); if (await act(() => api("/sources", "POST", { url: site, company }), "Added", refresh)) { site = ""; company = ""; } }}><input type="url" required aria-label="Career site address" placeholder="https://careers.company.com" bind:value={site}><input aria-label="Company name" placeholder="Company name" bind:value={company}><button>Add</button></form>
      {#if d.sources.length}<div class="scroll"><table><thead><tr><th>Company</th><th>Site</th><th>Jobs found</th><th>Last read</th><th></th></tr></thead><tbody>{#each d.sources as x (x.id)}<tr><td>{x.company}{#if x.found_by === "agent"}{" "}<span class="muted small">(found by the agent)</span>{/if}</td><td>{KIND[x.kind]}</td><td class="num">{x.jobs}</td><td>{x.last_error ?? ago(x.last_ok_at)}</td><td><button onclick={() => act(() => api(`/sources/${x.id}`, "PUT", { enabled: !x.enabled }), "", refresh)}>{x.enabled ? "Turn off" : "Turn on"}</button></td></tr>{/each}</tbody></table></div>{/if}</section>
  {/snippet}
</Load>
<style>
  .save { position: sticky; bottom: 0; display: flex; gap: 14px; align-items: center; padding: 12px 0; background: var(--night); border-top: 1px solid var(--rule); }
  .you { color: var(--you); }
  fieldset { border: 0; margin: 0; padding: 0; }
  .hours { display: flex; gap: 10px; align-items: center; }
  .add { display: grid; gap: 8px; grid-template-columns: minmax(0, 1fr) auto; }
  .three { grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) auto; }
  @media (max-width: 600px) { .add, .three { grid-template-columns: minmax(0, 1fr); } }
</style>
