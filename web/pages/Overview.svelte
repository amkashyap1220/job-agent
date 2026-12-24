<script lang="ts">
  import Events from "../Events.svelte";
  import Load from "../Load.svelte";
  import Mails from "../Mails.svelte";
  import { ago, api, until, type Event, type Mail } from "../lib.svelte";
  interface O { enabled: boolean; thinking: string; running: { task: string }[]; unanswered: Mail[]; events: Event[]; counts: Record<string, number>; recent: { at: number; event: string; detail: string; application_id: number | null }[]; next: Record<string, number>; thinkingWaiting: number; lastCheckIn: number | null; spent: number; setup: Record<string, boolean> }
  const tiles: [string, string, string][] = [["total", "Applications", "applications"], ["week", "Last 7 days", "applications"], ["waiting", "Awaiting response", "applications?show=waiting"], ["interviews", "Interviews", "applications?show=interview"], ["offers", "Offers", "applications?show=offer"], ["recommended", "Jobs to decide on", "jobs"]];
  const steps: [string, string, string][] = [["gmail", "Connect Gmail", "settings"], ["calendar", "Connect your calendar", "settings"], ["claude", "Connect Claude", "settings"], ["resume", "Upload your resume", "profile"], ["profile", "Check and confirm your profile", "profile"], ["titles", "Choose job titles and locations", "settings"]];
</script>
<Load load={() => api<O>("/overview")}>
  {#snippet children(o: O, refresh)}
    {#if o.counts.actions}<p class="need"><a href="#/actions">{o.counts.actions} {o.counts.actions === 1 ? "thing needs" : "things need"} you</a></p>{/if}
    {#if Object.values(o.setup).some((x) => !x)}
      <section class="panel"><h2>Finish setting up</h2><ul class="stack small">{#each steps as [k, name, to]}{#if !o.setup[k]}<li><a href="#/{to}">{name}</a></li>{/if}{/each}</ul></section>
    {/if}
    <ul class="tiles">{#each tiles as [k, name, to]}<li><a href="#/{to}"><strong>{o.counts[k]}</strong><span>{name}</span></a></li>{/each}</ul>
    <section><h2>Waiting for your reply</h2>{#if o.unanswered.length}<Mails mails={o.unanswered} {refresh} reply />{:else}<p class="muted">You have answered every employer.</p>{/if}</section>
    <section><h2>Coming up</h2>{#if o.events.length}<Events events={o.events} {refresh} />{:else}<p class="muted">Nothing is scheduled.</p>{/if}</section>
    <section><h2>Recent activity</h2>
      <p class="muted small">{o.enabled ? `Next job search ${until(o.next.discovery!)}.` : "The job search is off."} Next email check {until(o.next.email!)}. {o.thinkingWaiting ? `${o.thinkingWaiting} pieces of work wait for Claude` : "Nothing waits for Claude"}{o.thinking === "scheduled" ? `, which last checked in ${ago(o.lastCheckIn)}.` : `. It cost $${o.spent.toFixed(2)} this month.`}</p>
      <ul class="list small">{#each o.recent as r}<li class="row between"><span>{r.event[0]!.toUpperCase() + r.event.slice(1)}{#if r.detail}<span class="muted">: {r.detail}</span>{/if} {#if r.application_id}<a href="#/applications/{r.application_id}">Open</a>{/if}</span><span class="muted">{ago(r.at)}</span></li>{/each}</ul>
    </section>
  {/snippet}
</Load>
<style>
  .need { font: 600 20px var(--serif); }
  .need a { color: var(--you); }
  .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); border-block: 1px solid var(--rule); }
  .tiles a { display: grid; padding: 16px 0; text-decoration: none; }
  .tiles strong { font: 600 32px/1.1 var(--serif); }
  .tiles span { color: var(--muted); font-size: 13px; }
</style>
