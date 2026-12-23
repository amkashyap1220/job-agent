<script lang="ts">
  import FieldInput from "../FieldInput.svelte";
  import Fit from "../Fit.svelte";
  import Load from "../Load.svelte";
  import Status from "../Status.svelte";
  import { act, api, safe, STATUS, time } from "../lib.svelte";
  import type { Answers, Assessment, Field } from "../../src/schema";
  let { id }: { id: string } = $props();
  interface D { app: { id: number; status: string; error: string | null; screenshot_key: string | null; submit_intent_at: number | null; by_hand: number; updated_at: number; fields: Field[]; answers: Answers }; job: { kind: string; company: string; title: string; location: string; url: string; score: number | null; assessment: Assessment | null }; events: { to_status: string; note: string | null; at: number }[]; emails: { id: string; thread_id: string; sender: string; subject: string; received_at: number; summary: string }[]; actions: { id: number; title: string }[]; sends: boolean }
  const FROM: Record<string, string> = { profile: "From your profile", library: "You approved this before", ai: "Written by Claude", user: "Your answer", resume: "Your resume file" };
  const edits = $state<Record<string, string | string[]>>({});
  interface Other { id: number; company: string; title: string; status: string }
  let remember = $state(true), status = $state(""), other = $state(0), busy = $state(false);
  const post = (path: string, data: unknown = {}) => api(`/applications/${id}${path}`, "POST", data);
  const once = async (work: () => Promise<unknown>) => { busy = true; await work(); busy = false; };
</script>
<Load load={() => api<D>(`/applications/${id}`)}>
  {#snippet children({ app, job, events, emails, actions, sends }: D, refresh)}
    {const review = $derived(app.status === "awaiting_approval")}
    <div class="page">
      <header class="stack"><p><a href="#/applications">All applications</a></p>
        <div><h1>{job.title}</h1><p>{job.company}{#if job.location}<span class="muted">, {job.location}</span>{/if}</p></div>
        <div class="row"><Status value={app.status} />{#if safe(job.url)}<a href={safe(job.url)} target="_blank" rel="noreferrer">{job.kind === "email" ? "Open in Gmail" : "Job page"}</a>{/if}{#if app.by_hand}<span class="muted">Applied yourself</span>{/if}</div>
        {#if app.error}<p class="muted">{app.error}</p>{/if}
        {#if actions.length}<p><a href="#/actions">{actions.length} open {actions.length === 1 ? "item" : "items"} about this application</a></p>{/if}
      </header>

      {#if app.status === "filled"}
        <section class="panel"><h2>Filled in, not sent</h2><p>Check the picture below. Sending can't be undone.</p><div class="row"><button class="main" disabled={busy} onclick={() => once(() => act(() => post("/send"), "It will be sent within a few minutes", refresh))}>Send this application</button></div></section>
      {/if}
      {#if app.screenshot_key}
        <details open={app.status === "filled"}><summary>Picture of the form</summary><a href="/private/jobs/api/applications/{app.id}/screenshot" target="_blank"><img src="/private/jobs/api/applications/{app.id}/screenshot?v={app.updated_at}" alt="The application form as the agent left it"></a></details>
      {/if}

      {#if app.fields.length}
        <section><h2>Answers</h2>
          <ul class="list">
            {#each app.fields as f (f.key)}
              {const a = $derived(app.answers[f.key])}
              {#if a || f.required}
                <li class="stack"><div class="row between"><h3>{f.label || f.key}</h3><span class={["small", a?.source === "ai" ? "claude" : "muted"]}>{a ? FROM[a.source] : "Not answered yet"}</span></div>
                  {#if a && review && f.type !== "file"}
                    <FieldInput field={f} bind:value={() => edits[f.key] ?? a.value, (v) => (edits[f.key] = v)} />
                  {:else if a}<p class="pre">{f.type === "file" ? "Attached" : Array.isArray(a.value) ? a.value.join(", ") : a.value}</p>{/if}
                  {#if a?.source === "ai" && a.evidence?.length}<p class="small muted">Based on your profile: {a.evidence.map((e) => `“${e}”`).join(" ")}</p>{/if}
                </li>
              {/if}
            {/each}
          </ul>
          {#if review}
            <label class="check"><input type="checkbox" bind:checked={remember}> Remember these facts for other applications. Longer written answers are never reused.</label>
            <div class="row"><button class="main" disabled={busy} onclick={() => once(() => act(() => post("/approve", { answers: edits, remember }), "Approved", refresh))}>{sends ? "Approve and send" : "Approve"}</button><span class="muted">{sends ? "The agent sends it within a few minutes. This can't be undone." : "Test mode: the agent fills in the form and stops before sending."}</span></div>
          {/if}
        </section>
      {/if}

      {#if job.assessment}<section><h2>Fit: {job.score}</h2><Fit a={job.assessment} /></section>{/if}
      {#if emails.length}<section><h2>Email</h2><ul class="list">{#each emails as m}<li><a href="https://mail.google.com/mail/u/0/#all/{m.thread_id}" target="_blank" rel="noreferrer">{m.subject}</a><p class="muted small">{m.sender}, {time(m.received_at)}</p><p>{m.summary ?? "Waiting for Claude to read it"}</p></li>{/each}</ul></section>{/if}
      <section><h2>History</h2><ul class="list small">{#each events as e}<li class="row between"><span>{STATUS[e.to_status]?.name ?? e.to_status}{#if e.note}<span class="muted">: {e.note}</span>{/if}</span><span class="muted">{time(e.at)}</span></li>{/each}</ul></section>
      <section><h2>Change it yourself</h2>
        <div class="row">
          <select class="auto" aria-label="New status" bind:value={status}><option value="" disabled>Set status…</option>{#each ["submitted", "assessment", "interview", "offer", "rejected", "withdrawn"] as s}<option value={s}>{STATUS[s]!.name}</option>{/each}</select>
          <button disabled={!status || busy} onclick={() => once(() => act(() => post("/status", { status }), "Status updated", refresh))}>Update</button>
          {#if ["failed", "manual"].includes(app.status) && !app.submit_intent_at}<button disabled={busy} onclick={() => once(() => act(() => post("/retry"), "The agent will try again", refresh))}>Let the agent try again</button>{/if}
        </div>
        {#if job.kind === "email"}
          <Load load={() => api<Other[]>("/applications")}>
            {#snippet children(all: Other[])}
              <p>Is this the same application as another one? Its emails and history move there, and this entry goes away.</p>
              <div class="row">
                <select class="auto" aria-label="The other application" bind:value={other}><option value={0} disabled>Choose the other one…</option>{#each all.filter((o) => o.id !== app.id) as o (o.id)}<option value={o.id}>{o.title}, {o.company}</option>{/each}</select>
                <button disabled={!other || busy} onclick={() => once(() => act(async () => { await post("/join", { into: other }); location.hash = `#/applications/${other}`; }, "Joined", async () => undefined))}>Join them</button>
              </div>
            {/snippet}
          </Load>
        {/if}
      </section>
    </div>
  {/snippet}
</Load>
<style>
  img { display: block; width: 100%; max-width: 720px; margin-top: 12px; border: 1px solid var(--rule); }
  .auto { width: auto; }
  .claude { color: var(--you); }
</style>
