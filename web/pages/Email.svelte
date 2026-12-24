<script lang="ts">
  import Load from "../Load.svelte";
  import Mails from "../Mails.svelte";
  import { api, type Mail } from "../lib.svelte";
  let show = $state<"" | "in" | "out">(""), search = $state(""), limit = $state(50);
  const names = [["", "All"], ["in", "Received"], ["out", "Sent by you"]] as const;
</script>
<Load load={() => api<{ unanswered: Mail[]; all: Mail[] }>("/emails")}>
  {#snippet children(d: { unanswered: Mail[]; all: Mail[] }, refresh)}
    {const q = $derived(search.trim().toLowerCase()), list = $derived(d.all.filter((m) => (!show || m.direction === show) && (!q || `${m.subject} ${m.sender} ${m.recipient} ${m.company ?? ""} ${m.title ?? ""}`.toLowerCase().includes(q))))}
    <section><h2>Waiting for your reply</h2>{#if d.unanswered.length}<Mails mails={d.unanswered} {refresh} reply />{:else}<p class="muted">You have answered everything.</p>{/if}</section>
    <section><h2>All job email</h2>
      <div class="filters"><input type="search" placeholder="Search subject, person or company" aria-label="Search" bind:value={search}><div class="row" role="group" aria-label="Show">{#each names as [k, name]}<button aria-pressed={show === k} onclick={() => (show = k)}>{name}</button>{/each}</div></div>
      {#if list.length}<Mails mails={list.slice(0, limit)} {refresh} />{:else}<p class="muted">{d.all.length ? "No email matches." : "No job email read yet."}</p>{/if}
      {#if list.length > limit}<div><button onclick={() => (limit += 50)}>Show more</button></div>{/if}
    </section>
  {/snippet}
</Load>
<style>.filters { display: grid; gap: 12px; grid-template-columns: minmax(0, 1fr) auto; } [aria-pressed=true] { border-color: var(--accent); } @media (max-width: 600px) { .filters { grid-template-columns: minmax(0, 1fr); } }</style>
