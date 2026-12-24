<script lang="ts">
  import { act, api, gmail, MAIL_KIND, person, say, time, type Mail } from "./lib.svelte";
  let { mails, refresh, about = true, reply = false }: { mails: Mail[]; refresh: () => Promise<void>; about?: boolean; reply?: boolean } = $props();
</script>
<ul class="list">
  {#each mails as m (m.id)}
    <li class="stack">
      <div>
        <div class="row between"><h3>{m.subject || "No subject"}</h3><span class="muted small">{time(m.received_at)}</span></div>
        <p class="muted small">{m.direction === "out" ? `You wrote to ${person(m.recipient)}` : person(m.sender)}{MAIL_KIND[m.kind] ? ` · ${MAIL_KIND[m.kind]}` : ""}{#if about && m.application_id}{" · "}<a href="#/applications/{m.application_id}">{m.title}, {m.company}</a>{/if}{#if !reply && m.unanswered}{" · "}<span class="you">Waiting for your reply</span>{/if}</p>
        <p>{m.summary ?? ""}</p>
      </div>
      {#if m.body}<details><summary>Read the email</summary><p class="pre panel small">{m.body}</p></details>{/if}
      {#if m.suggested_reply && (reply || m.unanswered)}
        <details><summary>Suggested reply</summary><p class="pre panel small">{m.suggested_reply}</p><button onclick={() => navigator.clipboard.writeText(m.suggested_reply!).then(() => say("Copied"))}>Copy</button></details>
      {/if}
      <div class="row small"><a href={gmail(m.thread_id)} target="_blank" rel="noreferrer">{reply ? "Reply in Gmail" : "Open in Gmail"}</a>
        {#if reply || m.unanswered}<button class="link" onclick={() => act(() => api(`/emails/${m.id}/no-reply`, "POST", {}), "Taken off the list", refresh)}>No reply needed</button>{/if}</div>
    </li>
  {/each}
</ul>
<style>.you { color: var(--you); } .stack { gap: 8px; } details .panel { margin: 10px 0; }</style>
