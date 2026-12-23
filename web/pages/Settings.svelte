<script lang="ts">
  import Accounts from "../Accounts.svelte";
  import Load from "../Load.svelte";
  import { act, ago, api, KIND, route, say } from "../lib.svelte";
  import { MODELS, type Settings } from "../../src/schema";
  interface D { settings: Settings; gmail: boolean; mail: { imported: boolean; found: number; unread: number }; gmailReady: boolean; webhook: boolean; apiKey: boolean; spent: number; sources: { id: number; kind: string; token: string; company: string; enabled: number; found_by: string; last_ok_at: number | null; last_error: string | null; jobs: number }[] }
  let s = $state<Settings>(null!), saved = $state(""), site = $state(""), company = $state(""), hook = $state("");
  const load = async () => { const [d, sources] = await Promise.all([api<Omit<D, "sources">>("/settings"), api<D["sources"]>("/sources")]); s = d.settings; saved = JSON.stringify(s); return { ...d, sources }; };
  const dirty = $derived(JSON.stringify(s) !== saved);
  const lines = (v: string) => v.split("\n").map((x) => x.trim()).filter(Boolean);
  const g = route.now.query.get("gmail");
  if (g) { say(g === "connected" ? "Gmail is connected" : g, g !== "connected"); history.replaceState(null, "", "#/settings"); }
  const lists: [("titles" | "locations" | "excludeCompanies" | "excludeKeywords"), string, string][] = [["titles", "Job titles to look for", "Software Engineer\nApplication Developer"], ["locations", "Locations", "Chicago"], ["excludeCompanies", "Companies to skip, such as your current employer", ""], ["excludeKeywords", "Skip titles that contain", "Principal"]];
</script>
{#snippet num(name: string, key: "searchEveryHours" | "maxApplicationsPerDay" | "maxScoredPerDay" | "minScore" | "emailEveryMinutes" | "monthlyApiBudgetUsd", min: number, max: number)}
  <label><span>{name}</span><input type="number" required {min} {max} bind:value={s[key]}></label>
{/snippet}
<Load {load}>
  {#snippet children(d: D, refresh)}
    <form class="page" onsubmit={(e) => { e.preventDefault(); act(() => api("/settings", "PUT", $state.snapshot(s)), "Settings saved", refresh); }}>
      <section><h2>Agent</h2><label class="check"><input type="checkbox" bind:checked={s.agentEnabled}> The agent is on</label>
        <div class="grid2">{@render num("Search for jobs every (hours)", "searchEveryHours", 1, 168)}{@render num("Most applications per day", "maxApplicationsPerDay", 0, 50)}{@render num("Most jobs to score per day", "maxScoredPerDay", 0, 500)}{@render num("Lowest score to recommend", "minScore", 0, 100)}</div></section>
      <section><h2>What to look for</h2><div class="grid2">{#each lists as [k, name, hint]}<label><span>{name}</span><textarea rows="4" placeholder={hint} value={s[k].join("\n")} oninput={(e) => (s[k] = lines(e.currentTarget.value))}></textarea></label>{/each}
        <label><span>Remote work</span><select bind:value={s.remote}><option value="remote_or_listed">Remote, or in my locations</option><option value="remote_only">Remote only</option><option value="any">Anywhere</option></select></label>
        <label><span>Lowest yearly pay (USD)</span><input type="number" min="0" step="1000" value={s.salaryMin} oninput={(e) => (s.salaryMin = e.currentTarget.value ? Number(e.currentTarget.value) : null)} placeholder="No minimum"></label></div>
        <p class="muted small">One per line. Jobs that don't state pay or location are kept.</p></section>
      <section><h2>Applying</h2>
        <label class="check"><input type="checkbox" bind:checked={s.autoPrepare}> Prepare applications for recommended jobs without asking me about each job</label>
        <div class="grid2"><label><span>Approval</span><select bind:value={s.approval}><option value="always">Ask me before every application</option><option value="known_answers">Only ask when an answer is new</option></select></label>
          <label><span>Sending</span><select bind:value={s.submitMode}><option value="test">Test: fill in the form, don't send</option><option value="live">Live: send approved applications</option></select></label></div>
        {#if s.submitMode === "live" && s.approval === "known_answers"}<p class="warn">With these two settings, applications whose answers you have all approved before are sent without asking you.{#if s.autoPrepare} Jobs are also picked without asking you.{/if}</p>{/if}
        <label><span>Notes for written answers</span><textarea bind:value={s.writingNotes} placeholder="For example: keep it direct, mention that I like small teams"></textarea></label></section>
      <section><h2>Claude</h2>
        <label><span>Who does the thinking</span><select bind:value={s.thinking}><option value="scheduled">Scheduled Claude task, on your Claude subscription</option><option value="api">Claude API, paid per use</option></select></label>
        {#if s.thinking === "api"}<div class="grid2"><label><span>Model</span><select bind:value={s.apiModel}>{#each Object.entries(MODELS) as [k, m]}<option value={k}>{m.name} (${m.input} in, ${m.output} out per million tokens)</option>{/each}</select></label>{@render num("Stop at this much per month (USD)", "monthlyApiBudgetUsd", 0, 1000)}</div><p class="muted small">Spent this month: ${d.spent.toFixed(2)}.{#if !d.apiKey} The ANTHROPIC_API_KEY secret is not set yet.{/if}</p>{/if}</section>
      <section><h2>Email and notifications</h2>
        <label class="check"><input type="checkbox" bind:checked={s.emailEnabled}> Check email for replies from employers</label>
        <div class="grid2">{@render num("Check email every (minutes)", "emailEveryMinutes", 5, 1440)}<label><span>Time zone</span><input bind:value={s.timezone}></label></div>
        <label class="check"><input type="checkbox" bind:checked={s.notify}> Notify me when something needs me</label>
        <label class="check"><input type="checkbox" bind:checked={s.findBoards}> Look for new career sites once a day</label></section>
      <div class="save"><button class="main" disabled={!dirty}>Save settings</button>{#if dirty}<span class="muted">You have unsaved changes</span>{/if}</div>
    </form>

    <section><h2>Gmail</h2>
      {#if d.gmail}<p>Connected, read only. The agent can't send, change or delete mail.</p>{#if !d.mail.imported || d.mail.unread}<p class="muted">{d.mail.imported ? "" : "Going through your last two months of email. "}{d.mail.found - d.mail.unread} of {d.mail.found} emails found so far are read. Claude reads them when its hourly task runs.</p>{/if}<div><button onclick={() => act(() => api("/gmail", "DELETE"), "Disconnected", refresh)}>Disconnect</button></div>
      {:else if d.gmailReady}<p>The agent asks for read-only access. It can't send, change or delete mail. It first goes through your last two months of email to find jobs you applied to yourself.</p><div><button class="main" onclick={() => act(async () => { location.href = (await api<{ url: string }>("/gmail/connect", "POST")).url; })}>Connect Gmail</button></div>
      {:else}<p class="muted">The Google sign-in is not set up yet. See docs/SETUP.md in the repository.</p>{/if}</section>
    <section><h2>Notification address</h2><p class="muted">A webhook from ntfy, Discord or Slack. Messages only say how many items need you.</p>
      {#if d.webhook}<div class="row"><span>Set</span><button onclick={() => act(() => api("/webhook", "DELETE"), "Removed", refresh)}>Remove</button></div>
      {:else}<form class="add" onsubmit={async (e) => { e.preventDefault(); if (await act(() => api("/webhook", "PUT", { address: hook }), "A test message was sent", refresh)) hook = ""; }}><input type="url" required aria-label="Webhook address" placeholder="https://" bind:value={hook}><button>Save and test</button></form>{/if}</section>
    <section><h2>Career sites</h2><p class="muted">Paste a company's career page, such as careers.company.com. The agent looks for the job system behind it and reads Greenhouse, Lever, Ashby, SmartRecruiters, Recruitee and Workday.</p>
      <form class="add three" onsubmit={async (e) => { e.preventDefault(); if (await act(() => api("/sources", "POST", { url: site, company }), "Added", refresh)) { site = ""; company = ""; } }}><input type="url" required aria-label="Career site address" placeholder="https://careers.company.com" bind:value={site}><input aria-label="Company name" placeholder="Company name" bind:value={company}><button>Add</button></form>
      {#if d.sources.length}<div class="scroll"><table><thead><tr><th>Company</th><th>Site</th><th>Jobs found</th><th>Last read</th><th></th></tr></thead><tbody>{#each d.sources as x (x.id)}<tr><td>{x.company}{#if x.found_by === "agent"}<span class="muted small"> (found by the agent)</span>{/if}</td><td>{KIND[x.kind]}</td><td class="num">{x.jobs}</td><td>{x.last_error ?? ago(x.last_ok_at)}</td><td><button onclick={() => act(() => api(`/sources/${x.id}`, "PUT", { enabled: !x.enabled }), "", refresh)}>{x.enabled ? "Turn off" : "Turn on"}</button></td></tr>{/each}</tbody></table></div>{/if}</section>
    <Accounts />
  {/snippet}
</Load>
<style>
  .save { position: sticky; bottom: 0; display: flex; gap: 14px; align-items: center; padding: 12px 0; background: var(--night); border-top: 1px solid var(--rule); }
  .warn { color: var(--you); }
  .add { display: grid; gap: 8px; grid-template-columns: minmax(0, 1fr) auto; }
  .three { grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) auto; }
  @media (max-width: 600px) { .add, .three { grid-template-columns: minmax(0, 1fr); } }
</style>
