<script lang="ts">
  import Load from "../Load.svelte";
  import { act, ago, api, open, safe, STATUS } from "../lib.svelte";
  interface Item { id: number; kind: string; title: string; detail: string | null; application_id: number | null; created_at: number; payload: { url?: string; suggestedStatus?: string; retryThinking?: number; add?: { status: string }; event?: number; entry?: string } }
  const load = async () => { const a = await api<Item[]>("/actions"); open.actions = a.length; return a; };
  const post = (path: string, data: unknown = {}) => () => api(path, "POST", data);
  /** Changes something, then closes the item */
  const then = (i: Item, path: string, data: unknown = {}) => async () => { await api(path, "POST", data); await api(`/actions/${i.id}/done`, "POST", {}); };
</script>
<Load {load}>
  {#snippet children(items: Item[], refresh)}
    {#if !items.length}<p class="muted">Nothing needs you right now. Emails to answer are on the <a href="#/email">Email page</a>.</p>{/if}
    <ul class="list">
      {#each items as i (i.id)}
        <li class="stack">
          <div><div class="row between"><h2>{i.title}</h2><span class="muted small">{ago(i.created_at)}</span></div>{#if i.detail}<p class="muted">{i.detail}</p>{/if}</div>
          <div class="row">
            {#if i.kind === "calendar_check"}
              <button class="main" onclick={() => act(then(i, `/events/${i.payload.event}/same`, { entry: i.payload.entry, same: true }), "Nothing is added", refresh)}>Yes, it's the same</button>
              <button onclick={() => act(then(i, `/events/${i.payload.event}/same`, { entry: i.payload.entry, same: false }), "It is added within a minute", refresh)}>No, add it</button>
            {:else if i.kind === "event_done"}
              <button class="main" onclick={() => act(then(i, `/events/${i.payload.event}/done`), "Marked as done", refresh)}>Yes, it's done</button>
              <button onclick={() => act(then(i, `/events/${i.payload.event}/replan`), "A new time is picked within a minute", refresh)}>No, pick another time</button>
            {:else if i.kind === "status_check" && i.application_id && i.payload.suggestedStatus}
              <button class="main" onclick={() => act(then(i, `/applications/${i.application_id}/status`, { status: i.payload.suggestedStatus }), "Status updated", refresh)}>Yes, mark as {STATUS[i.payload.suggestedStatus]!.name.toLowerCase()}</button>
            {:else if i.kind === "status_check" && i.payload.add}
              <button class="main" onclick={() => act(post(`/actions/${i.id}/add`), "Added to your applications", refresh)}>Yes, add it as {STATUS[i.payload.add.status]!.name.toLowerCase()}</button>
            {:else if i.kind === "error" && i.payload.retryThinking}
              <button class="main" onclick={() => act(post(`/actions/${i.id}/retry`), "It will be tried again", refresh)}>Try again</button>
            {/if}
            {#if i.payload.url && safe(i.payload.url)}<a class="btn" href={safe(i.payload.url)} target="_blank" rel="noreferrer">{i.kind === "system" ? "Open Google Cloud" : "Open in Gmail"}</a>{/if}
            {#if i.application_id}<a class="btn" href="#/applications/{i.application_id}">Open application</a>{/if}
            {#if i.kind === "profile"}<a class="btn" href="#/profile">Check profile</a>{/if}
            {#if i.kind === "system"}<a class="btn" href="#/settings">Open Settings</a>{/if}
            {#if !["calendar_check", "event_done"].includes(i.kind)}<button onclick={() => act(post(`/actions/${i.id}/done`), "", refresh)}>{i.kind === "status_check" ? "No" : "Done"}</button>{/if}
          </div>
        </li>
      {/each}
    </ul>
  {/snippet}
</Load>
