<script lang="ts">
  import Load from "../Load.svelte";
  import { act, ago, api, time } from "../lib.svelte";
  interface L { id: number; at: number; actor: string; event: string; detail: string; level: string; application_id: number | null }
  interface A { log: L[]; runs: { id: number; task: string; status: string; summary: string | null; error: string | null; started_at: number }[]; thinking: { kind: string; status: string; n: number; oldest: number }[] }
  const TASK: Record<string, string> = { discovery: "Job search", boards: "Career site search", email: "Email check", calendar: "Calendar", cleanup: "Clearing old jobs", api: "Claude API" };
  const WORK: Record<string, string> = { score: "jobs to score", email: "emails to read", import: "batches of older emails to read", sent: "batches of sent emails to read", details: "batches of emails to collect details from", profile: "resume to read", boards: "web searches" };
  let more = $state.raw<L[]>([]), onlyErrors = $state(false);
</script>
<Load load={() => { more = []; return api<A>("/activity"); }}>
  {#snippet children(d: A, refresh)}
    <div class="row">{#each ["email", "calendar", "discovery", "boards"] as t}<button onclick={() => act(() => api(`/run/${t}`, "POST"), "It starts within a minute", refresh)}>{{ discovery: "Search for jobs now", boards: "Find career sites now", email: "Check email now", calendar: "Update the calendar now" }[t]}</button>{/each}</div>
    <section><h2>Waiting for Claude</h2>
      {#if !d.thinking.length}<p class="muted">Nothing is waiting.</p>{/if}
      <ul>{#each d.thinking as t}<li>{t.n} {WORK[t.kind] ?? t.kind} <span class="muted">({t.status === "claimed" ? "being worked on" : t.status}, oldest from {ago(t.oldest)})</span></li>{/each}</ul>
    </section>
    <section><h2>Runs</h2><div class="scroll"><table><thead><tr><th>Started</th><th>Task</th><th>Result</th></tr></thead><tbody>
      {#each d.runs as r (r.id)}<tr><td class="num status-cell">{time(r.started_at)}</td><td>{TASK[r.task] ?? r.task}</td><td><span class="status {r.status === 'ok' ? 'good' : r.status === 'error' ? 'bad' : 'busy'}">{r.status === "ok" ? "Done" : r.status === "error" ? "Failed" : "Running"}</span> <span class="muted">{r.error ?? r.summary ?? ""}</span></td></tr>{:else}<tr><td colspan="3" class="muted">No runs yet.</td></tr>{/each}
    </tbody></table></div></section>
    <section><div class="row between"><h2>Audit log</h2><label class="check small"><input type="checkbox" bind:checked={onlyErrors}> Problems only</label></div>
      <ul class="list small">{#each [...d.log, ...more].filter((l) => !onlyErrors || l.level !== "info") as l (l.id)}<li class="row between"><span><span class={l.level === "error" ? "bad" : ""}>{l.event[0]!.toUpperCase() + l.event.slice(1)}</span>{#if l.detail}<span class="muted">: {l.detail}</span>{/if} {#if l.application_id}<a href="#/applications/{l.application_id}">Open</a>{/if}</span><span class="muted">{l.actor === "agent" ? "Agent" : "You"}, {time(l.at)}</span></li>{/each}</ul>
      {#if [...d.log, ...more].length >= 200}<div><button onclick={() => act(async () => { more = [...more, ...(await api<A>(`/activity?before=${[...d.log, ...more].at(-1)!.id}`)).log]; })}>Show older</button></div>{/if}
    </section>
  {/snippet}
</Load>
<style>.bad { color: var(--bad); } .status-cell { white-space: nowrap; }</style>
