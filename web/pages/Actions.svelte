<script lang="ts">
  import Load from "../Load.svelte";
  import SignIn from "../SignIn.svelte";
  import FieldInput from "../FieldInput.svelte";
  import { act, ago, api, open, safe, say, STATUS } from "../lib.svelte";
  import type { Field } from "../../src/schema";
  interface Item { id: number; kind: string; title: string; detail: string | null; application_id: number | null; created_at: number; payload: { url?: string; field?: Field; suggestedReply?: string; suggestedStatus?: string; unsure?: boolean; retryThinking?: number; add?: { status: string }; account?: number } }
  const load = async () => { const a = await api<Item[]>("/actions"); open.actions = a.length; return a; };
  const answers = $state<Record<number, string | string[]>>({}), scope = $state<Record<number, string>>({});
  const mail = (k: string) => ["recruiter", "interview", "assessment", "offer", "status_check"].includes(k);
  const post = (path: string, data: unknown = {}) => () => api(path, "POST", data);
</script>
<Load {load}>
  {#snippet children(items: Item[], refresh)}
    {#if !items.length}<p class="muted">Nothing needs you right now.</p>{/if}
    <ul class="list">
      {#each items as i (i.id)}
        <li class="stack">
          <div><div class="row between"><h2>{i.title}</h2><span class="muted small">{ago(i.created_at)}</span></div>{#if i.detail}<p class="muted">{i.detail}</p>{/if}</div>
          {#if i.kind === "question" && i.payload.field}
            {#if i.payload.field.type === "file"}
              <p>The agent only uploads your resume. Apply yourself for this one.</p>
              <div class="row"><button onclick={() => act(post(`/applications/${i.application_id}/status`, { status: "manual" }), "", refresh)}>I'll apply myself</button></div>
            {:else}
              <FieldInput field={i.payload.field} bind:value={() => answers[i.id] ?? (i.payload.field!.type === "multiselect" ? [] : ""), (v) => (answers[i.id] = v)} />
              <div class="row">
                <button class="main" onclick={() => act(post(`/actions/${i.id}/answer`, { value: answers[i.id], scope: scope[i.id] ?? "always" }), "Answer saved", refresh)} disabled={!answers[i.id]?.length}>Save answer</button>
                <select class="auto" aria-label="When to use this answer again" value={scope[i.id] ?? "always"} onchange={(e) => (scope[i.id] = e.currentTarget.value)}><option value="always">Use it for every application</option><option value="company">Only for this company</option><option value="once">Only this once</option></select>
              </div>
            {/if}
          {/if}
          {#if i.kind === "sign_in" && i.payload.account}<SignIn account={i.payload.account} done={refresh} />{/if}
          {#if i.payload.suggestedReply}
            <details><summary>Suggested reply</summary><p class="pre panel">{i.payload.suggestedReply}</p><button onclick={() => navigator.clipboard.writeText(i.payload.suggestedReply!).then(() => say("Copied"))}>Copy</button></details>
          {/if}
          <div class="row">
            {#if i.kind === "verify"}
              <button class="main" onclick={() => act(post(`/applications/${i.application_id}/status`, { status: "submitted" }), "Marked as applied", refresh)}>It was sent</button>
              <button onclick={() => act(post(`/applications/${i.application_id}/status`, { status: "manual" }), "", refresh)}>It was not sent</button>
            {:else if i.kind === "manual"}
              <button onclick={() => act(post(`/applications/${i.application_id}/status`, { status: "submitted" }), "Marked as applied", refresh)}>I applied</button>
            {:else if i.kind === "status_check" && i.application_id && i.payload.suggestedStatus}
              <button class="main" onclick={() => act(post(`/applications/${i.application_id}/status`, { status: i.payload.suggestedStatus }), "Status updated", refresh)}>Yes, mark as {STATUS[i.payload.suggestedStatus]!.name.toLowerCase()}</button>
            {:else if i.payload.unsure && i.application_id && i.payload.suggestedStatus}
              <button class="main" onclick={() => act(post(`/applications/${i.application_id}/status`, { status: i.payload.suggestedStatus }), "Status updated", refresh)}>Mark that application as {STATUS[i.payload.suggestedStatus]!.name.toLowerCase()}</button>
            {:else if i.kind === "status_check" && i.payload.add}
              <button class="main" onclick={() => act(post(`/actions/${i.id}/add`), "Added to your applications", refresh)}>Yes, add it as {STATUS[i.payload.add.status]!.name.toLowerCase()}</button>
            {:else if i.kind === "error" && i.payload.retryThinking}
              <button class="main" onclick={() => act(post(`/actions/${i.id}/retry`), "It will be tried again", refresh)}>Try again</button>
            {:else if i.kind === "error" && i.application_id}
              <button class="main" onclick={() => act(post(`/applications/${i.application_id}/retry`), "It will be tried again", refresh)}>Try again</button>
            {/if}
            {#if i.payload.url && safe(i.payload.url)}<a class="btn" href={safe(i.payload.url)} target="_blank" rel="noreferrer">{mail(i.kind) ? "Open in Gmail" : "Open the job page"}</a>{/if}
            {#if i.application_id}<a class="btn" href="#/applications/{i.application_id}">{i.kind === "approval" ? "Review and approve" : i.kind === "filled" ? "See the form and send" : "Open application"}</a>{/if}
            {#if i.kind === "profile"}<a class="btn" href="#/profile">Check profile</a>{/if}
            {#if i.kind === "system"}<a class="btn" href="#/settings">Open Settings</a>{/if}
            {#if !["question", "approval", "sign_in"].includes(i.kind)}<button onclick={() => act(post(`/actions/${i.id}/done`), "", refresh)}>{i.kind === "status_check" ? "No" : "Done"}</button>{/if}
          </div>
        </li>
      {/each}
    </ul>
  {/snippet}
</Load>
<style>.auto { width: auto; }</style>
