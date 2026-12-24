<script lang="ts">
  import Events from "../Events.svelte";
  import Load from "../Load.svelte";
  import { api, type Event } from "../lib.svelte";
</script>
<Load load={() => api<{ calendar: boolean; events: Event[] }>("/events")}>
  {#snippet children(d: { calendar: boolean; events: Event[] }, refresh)}
    {const next = $derived(d.events.filter((e) => e.status === "open")), past = $derived(d.events.filter((e) => e.status !== "open").reverse())}
    {#if !d.calendar}<p class="panel">Your Google Calendar is not connected, so nothing is added there and no time is picked for assessments. <a href="#/settings">Connect it in Settings</a></p>{/if}
    <section><h2>Coming up</h2>{#if next.length}<Events events={next} {refresh} />{:else}<p class="muted">Nothing is scheduled. Interviews and assessments from your email appear here.</p>{/if}</section>
    {#if past.length}<section><h2>Earlier</h2><Events events={past} {refresh} /></section>{/if}
  {/snippet}
</Load>
