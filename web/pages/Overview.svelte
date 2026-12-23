<script lang="ts">
  import Load from "../Load.svelte";
  import { ago, api, until } from "../lib.svelte";
  interface O { enabled: boolean; submitMode: string; thinking: string; running: { task: string }[]; counts: Record<string, number>; recent: { at: number; event: string; detail: string; level: string; application_id: number | null }[]; next: Record<string, number>; thinkingWaiting: number; lastCheckIn: number | null; spent: number; setup: Record<string, boolean> }
  const tiles: [string, string, string][] = [["today", "Applied today", "applications"], ["total", "Applications", "applications"], ["waiting", "Awaiting response", "applications?show=waiting"], ["interviews", "Interviews", "applications?show=interview"], ["offers", "Offers", "applications?show=offer"], ["rejections", "Rejections", "rejections"]];
  const steps: [string, string, string][] = [["resume", "Upload your resume", "profile"], ["profile", "Check and confirm your profile", "profile"], ["titles", "Choose job titles and locations", "settings"], ["claude", "Connect Claude", "settings"], ["sources", "Add career sites, or let the agent find them", "settings"], ["gmail", "Connect Gmail", "settings"]];
  const TASK: Record<string, string> = { discovery: "Searching for jobs", boards: "Looking for career sites", email: "Reading email", apply: "Working on applications", api: "Asking Claude" };
</script>
<Load load={() => api<O>("/overview")}>
  {#snippet children(o: O)}
    <section>
      <h2>{!o.enabled ? "The agent is paused" : o.running.length ? o.running.map((r) => TASK[r.task]).join(", ") : "The agent is on and waiting"}</h2>
      <dl class="facts">
        {#if o.enabled}<div><dt>Next job search</dt><dd>{until(o.next.discovery!)}</dd></div>{/if}
        <div><dt>Waiting for Claude</dt><dd>{o.thinkingWaiting}</dd></div>
        {#if o.thinking === "scheduled"}<div><dt>Claude last checked in</dt><dd>{ago(o.lastCheckIn)}</dd></div>{:else}<div><dt>Claude API this month</dt><dd>${o.spent.toFixed(2)}</dd></div>{/if}
        <div><dt>Sending</dt><dd>{o.submitMode === "live" ? "On for approved applications" : "Test mode, nothing is sent"}</dd></div>
      </dl>
      {#if !o.enabled}<p><a href="#/settings">Turn it on in Settings</a></p>{/if}
    </section>
    {#if Object.values(o.setup).some((x) => !x)}
      <section class="panel"><h2>Finish setting up</h2>
        <ul class="stack small">{#each steps as [k, name, to]}<li>{#if o.setup[k]}<span class="muted">Done: {name}</span>{:else}<a href="#/{to}">{name}</a>{/if}</li>{/each}</ul>
      </section>
    {/if}
    {#if o.counts.actions}<p class="need"><a href="#/actions">{o.counts.actions} {o.counts.actions === 1 ? "thing needs" : "things need"} you</a></p>{/if}
    <ul class="tiles">{#each tiles as [k, name, to]}<li><a href="#/{to}"><strong>{o.counts[k]}</strong><span>{name}</span></a></li>{/each}</ul>
    <section><h2>Recent activity</h2>
      {#if !o.recent.length}<p class="muted">Nothing yet.</p>{/if}
      <ul class="list small">{#each o.recent as r}<li class="row between"><span>{r.event[0]!.toUpperCase() + r.event.slice(1)}{#if r.detail}<span class="muted">: {r.detail}</span>{/if} {#if r.application_id}<a href="#/applications/{r.application_id}">Open</a>{/if}</span><span class="muted">{ago(r.at)}</span></li>{/each}</ul>
    </section>
  {/snippet}
</Load>
<style>
  .facts { display: flex; flex-wrap: wrap; gap: 12px 36px; }
  dt { color: var(--muted); font-size: 13px; }
  .need { font: 600 20px var(--serif); }
  .need a { color: var(--you); }
  .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); border-block: 1px solid var(--rule); }
  .tiles a { display: grid; padding: 16px 0; text-decoration: none; }
  .tiles strong { font: 600 32px/1.1 var(--serif); }
  .tiles span { color: var(--muted); font-size: 13px; }
</style>
