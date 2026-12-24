<script lang="ts">
  import Events from "../Events.svelte";
  import Fit from "../Fit.svelte";
  import Load from "../Load.svelte";
  import Mails from "../Mails.svelte";
  import Status from "../Status.svelte";
  import { act, api, date, pay, safe, STATUS, time, type Event, type Mail } from "../lib.svelte";
  import type { Assessment } from "../../src/schema";
  let { id }: { id: string } = $props();
  interface Person { id: number; name: string; title: string; email: string; phone: string; linkedin: string; linkedin_sure: number }
  interface D { app: { id: number; status: string; submitted_at: number | null; created_at: number; notes: string; keep: boolean; cleared_at: number | null }; job: { kind: string; company: string; title: string; location: string; url: string; salary_min: number | null; salary_max: number | null; description: string | null; score: number | null; assessment: Assessment | null }; history: { to_status: string; note: string | null; at: number }[]; emails: Mail[]; people: Person[]; events: Event[]; actions: { id: number }[] }
  interface Other { id: number; company: string; title: string }
  let status = $state(""), other = $state(0), busy = $state(false), notes = $state(""), savedNotes = $state(""), pasted = $state(""), editing = $state(false);
  const load = async () => { const d = await api<D>(`/applications/${id}`); if (notes === savedNotes) notes = d.app.notes; savedNotes = d.app.notes; return d; };
  const post = (path: string, data: unknown = {}) => api(`/applications/${id}${path}`, "POST", data);
  const put = (data: unknown) => api(`/applications/${id}`, "PUT", data);
  const once = async (work: () => Promise<unknown>) => { busy = true; await work(); busy = false; };
</script>
<Load {load}>
  {#snippet children({ app, job, history, emails, people, events, actions }: D, refresh)}
    <div class="page">
      <header class="stack"><p><a href="#/applications">All applications</a></p>
        <div><h1>{job.title}</h1><p>{job.company}<span class="muted">{[job.location && `, ${job.location}`, pay(job.salary_min, job.salary_max) && `, ${pay(job.salary_min, job.salary_max)}`].filter(Boolean).join("")}</span></p></div>
        <div class="row"><Status value={app.status} /><span class="muted">Applied {date(app.submitted_at ?? app.created_at)}</span>{#if safe(job.url)}<a href={safe(job.url)} target="_blank" rel="noreferrer">{job.url.startsWith("https://mail.google.com/") ? "First email" : "Job page"}</a>{/if}</div>
        {#if actions.length}<p><a href="#/actions">{actions.length} open {actions.length === 1 ? "item" : "items"} about this application</a></p>{/if}
        {#if app.cleared_at}<p class="panel">The details of this job were cleared on {date(app.cleared_at)}, because it was over. The emails are still in your Gmail. If it is not over, set its status below and the emails are collected again.</p>{/if}
      </header>

      {#if events.length}<section><h2>Schedule</h2><Events {events} {refresh} link={false} /></section>{/if}

      {#if !app.cleared_at}
        <section><h2>People</h2>
          {#if people.length}<ul class="list">{#each people as p (p.id)}<li><h3>{p.name}</h3>{#if p.title}<p>{p.title}</p>{/if}
            <p class="row small">{#if p.email}<a href="mailto:{p.email}">{p.email}</a>{/if}{#if p.phone}<a href="tel:{p.phone}">{p.phone}</a>{/if}{#if p.linkedin && safe(p.linkedin)}<span><a href={safe(p.linkedin)} target="_blank" rel="noreferrer">LinkedIn</a>{#if !p.linkedin_sure}{" "}<span class="muted">(possible match from a web search)</span>{/if}</span>{/if}</p></li>{/each}</ul>
          {:else}<p class="muted">No names found in the emails yet.</p>{/if}</section>

        <section><h2>Notes</h2><textarea aria-label="Notes" rows="4" bind:value={notes} placeholder="Anything you want to remember about this job"></textarea>
          {#if notes !== savedNotes}<div><button class="main" disabled={busy} onclick={() => once(() => act(() => put({ notes }), "Notes saved", async () => { savedNotes = notes; await refresh(); }))}>Save notes</button></div>{/if}</section>

        <section><div class="row between"><h2>Job description</h2>{#if job.description}<button class="link small" onclick={() => { editing = !editing; pasted = job.description!; }}>{editing ? "Close" : "Replace it"}</button>{/if}</div>
          {#if job.description && !editing}
            {#if job.assessment}<h3>Requirements, compared with your profile: {job.score} of 100</h3><Fit a={job.assessment} />{/if}
            <details open={!job.assessment}><summary>The full description</summary><p class="pre panel">{job.description}</p></details>
          {:else}
            {#if !job.description}<p class="muted">Not found yet. Claude looks for it on the employer's own site, or you can paste it here.</p>{/if}
            <textarea aria-label="Job description" rows="8" bind:value={pasted} placeholder="Paste the job description"></textarea>
            <div><button disabled={busy || !pasted.trim()} onclick={() => once(() => act(() => put({ description: pasted }), "Saved. Claude lists the requirements next.", async () => { editing = false; await refresh(); }))}>Save description</button></div>
          {/if}</section>

        <section><h2>Emails</h2>{#if emails.length}<Mails mails={emails} {refresh} about={false} />{:else}<p class="muted">No emails about this job yet.</p>{/if}</section>
      {/if}

      <section><h2>History</h2><ul class="list small">{#each history as e}<li class="row between"><span>{STATUS[e.to_status]?.name ?? e.to_status}{#if e.note}<span class="muted">: {e.note}</span>{/if}</span><span class="muted">{time(e.at)}</span></li>{/each}</ul></section>
      <section><h2>Change it yourself</h2>
        <div class="row">
          <select class="auto" aria-label="New status" bind:value={status}><option value="" disabled>Set status…</option>{#each ["submitted", "assessment", "interview", "offer", "rejected", "withdrawn"] as s}<option value={s}>{STATUS[s]!.name}</option>{/each}</select>
          <button disabled={!status || busy} onclick={() => once(() => act(() => post("/status", { status }), "Status updated", refresh))}>Update</button>
        </div>
        {#if !app.cleared_at}<label class="check"><input type="checkbox" checked={app.keep} onchange={(e) => { const keep = e.currentTarget.checked; act(() => put({ keep }), keep ? "It is kept" : "It is cleared once the job is over", refresh); }}> Keep everything about this job, even after a rejection or 45 quiet days</label>{/if}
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
<style>.auto { width: auto; max-width: 100%; }</style>
