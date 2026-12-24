<script lang="ts">
  import { act, api, date, gmail, longTime, safe, type Event } from "./lib.svelte";
  let { events, refresh, link = true }: { events: Event[]; refresh: () => Promise<void>; link?: boolean } = $props();
  const post = (e: Event, what: string) => () => api(`/events/${e.id}/${what}`, "POST", {});
  const where = (e: Event) => (e.status === "cancelled" ? "Called off" : e.status === "done" ? "Done" : e.calendar_id === "none" ? "Not on your calendar, because you removed it" : e.calendar_id ? (e.calendar_own ? "On your calendar" : "Already on your calendar") : "Not on your calendar yet");
</script>
<ul class="list">
  {#each events as e (e.id)}
    <li class="stack">
      <div>
        <h3>{#if link && e.application_id}<a href="#/applications/{e.application_id}">{e.title}</a>{:else}{e.title}{/if}</h3>
        <p>{e.starts_at ? longTime(e.starts_at) : "No time picked yet"}<span class="muted">, {e.minutes} minutes{#if e.due_at}, due {longTime(e.due_at)}{/if}</span></p>
        <p class="muted small">{where(e)}{#if e.evidence}{" · "}“{e.evidence}”{/if}</p>
      </div>
      <div class="row small">
        {#if e.link && safe(e.link)}<a href={safe(e.link)} target="_blank" rel="noreferrer">{e.what === "assessment" ? "Open the assessment" : "Join link"}</a>{/if}
        {#if e.thread_id}<a href={gmail(e.thread_id)} target="_blank" rel="noreferrer">Email</a>{/if}
        {#if e.status === "open"}
          <button class="link" onclick={() => act(post(e, "done"), "Marked as done", refresh)}>Done</button>
          {#if !e.fixed}<button class="link" onclick={() => act(post(e, "replan"), "A new time is picked within a minute", refresh)}>Pick another time</button>{/if}
          <button class="link" onclick={() => act(post(e, "cancelled"), `Removed. It was planned for ${date(e.starts_at ?? e.due_at)}.`, refresh)}>Remove</button>
        {/if}
      </div>
    </li>
  {/each}
</ul>
<style>.stack { gap: 8px; }</style>
