<script lang="ts">
  import Load from "./Load.svelte";
  import { act, ago, api, say } from "./lib.svelte";
  interface A { id: number; host: string; company: string; email: string; signed_in_at: number | null }
  let shown = $state<Record<number, string>>({}), changed = $state<Record<number, string>>({});
  const show = (id: number) => act(async () => { shown[id] = (await api<{ password: string }>(`/accounts/${id}/password`, "POST", {})).password; });
</script>
<Load load={() => api<A[]>("/accounts")}>
  {#snippet children(list: A[], refresh)}
    <section><h2>Employer accounts</h2><p class="muted">Workday needs a separate account for each employer. The agent makes a different password for each and keeps it encrypted.</p>
      {#if !list.length}<p class="muted">None yet. One is added the first time an employer asks for an account.</p>{:else}
        <ul class="list">{#each list as a (a.id)}
          <li class="stack"><div class="row between"><div><h3>{a.company}</h3><p class="muted small">{a.email} · {a.signed_in_at ? `signed in ${ago(a.signed_in_at)}` : "not signed in yet"}</p></div>
            <div class="row">{#if shown[a.id]}<code>{shown[a.id]}</code><button onclick={() => navigator.clipboard.writeText(shown[a.id]!).then(() => say("Copied"))}>Copy</button><button onclick={() => delete shown[a.id]}>Hide</button>{:else}<button onclick={() => show(a.id)}>Show password</button>{/if}</div></div>
            <details><summary>Use a different password</summary><form class="row" onsubmit={async (e) => { e.preventDefault(); if (await act(() => api(`/accounts/${a.id}`, "PUT", { password: changed[a.id] }), "Password saved here. It is not changed on the employer's site.", refresh)) { delete changed[a.id]; delete shown[a.id]; } }}><input type="password" autocomplete="off" minlength="8" required aria-label="Password for {a.company}" bind:value={() => changed[a.id] ?? "", (v) => (changed[a.id] = v)}><button>Save</button></form></details></li>
        {/each}</ul>{/if}</section>
  {/snippet}
</Load>
<style>code { overflow-wrap: anywhere; } form input { width: auto; flex: 1 1 200px; }</style>
