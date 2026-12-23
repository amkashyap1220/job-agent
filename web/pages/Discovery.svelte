<script lang="ts">
  import Fit from "../Fit.svelte";
  import Load from "../Load.svelte";
  import { act, api, date, KIND, pay, safe } from "../lib.svelte";
  import type { Assessment } from "../../src/schema";
  interface J { id: number; company: string; title: string; location: string; salary_min: number | null; salary_max: number | null; url: string; kind: string; status: string; reason: string | null; score: number | null; assessment: Assessment | null; priority: number; found_at: number }
  const tabs: [string, string, string[]][] = [["recommended", "Recommended", ["recommended"]], ["paste", "Needs a description", ["needs_description"]], ["waiting", "Waiting for a score", ["new", "scoring"]], ["other", "Not a match", ["low_match", "filtered", "duplicate", "dismissed"]]];
  let tab = $state("recommended"), adding = $state(false), pasted = $state<Record<number, string>>({});
  const blank = { url: "", company: "", title: "", location: "", description: "", alreadyApplied: false };
  let job = $state({ ...blank });
  const post = (path: string, data: unknown = {}) => () => api(`/jobs${path}`, "POST", data);
</script>
<Load load={() => api<J[]>("/jobs")}>
  {#snippet children(all: J[], refresh)}
    {const list = $derived(all.filter((j) => tabs.find((t) => t[0] === tab)![2].includes(j.status)))}
    <div class="row between">
      <div class="row" role="group" aria-label="Show">{#each tabs as [k, name, statuses]}<button aria-pressed={tab === k} onclick={() => (tab = k)}>{name} <span class="muted">&nbsp;{all.filter((j) => statuses.includes(j.status)).length}</span></button>{/each}</div>
      <button onclick={() => (adding = !adding)}>{adding ? "Close" : "Add a job"}</button>
    </div>
    {#if adding}
      <form class="panel stack" onsubmit={async (e) => { e.preventDefault(); if (await act(post("", job), "Job added", refresh)) { job = { ...blank }; adding = false; } }}>
        <label><span>Link to the job</span><input type="url" required bind:value={job.url} placeholder="https://"></label>
        <p class="muted small">Greenhouse, Lever, Ashby and Workday links, and most company career pages, fill in the rest by themselves. For LinkedIn, enter the company and title. Claude then looks for the job on the employer's own site.</p>
        <div class="grid2"><label><span>Company</span><input bind:value={job.company}></label><label><span>Job title</span><input bind:value={job.title}></label><label><span>Location</span><input bind:value={job.location}></label></div>
        <label><span>Description</span><textarea rows="6" bind:value={job.description}></textarea></label>
        <label class="check"><input type="checkbox" bind:checked={job.alreadyApplied}> I already applied to this job</label>
        <div><button class="main">Add job</button></div>
      </form>
    {/if}
    {#if !list.length}<p class="muted">{tab === "recommended" ? "No recommended jobs yet. The agent adds them here as it finds and scores them." : "Nothing here."}</p>{/if}
    <ul class="list">
      {#each list as j (j.id)}
        <li class="job">
          <div class={["score", { muted: j.score === null }]}>{j.score ?? "–"}</div>
          <div class="stack">
            <div><h2>{#if safe(j.url)}<a href={safe(j.url)} target="_blank" rel="noreferrer">{j.title}</a>{:else}{j.title}{/if}</h2>
              <p>{j.company}</p><p class="muted small">{[j.location, pay(j.salary_min, j.salary_max), KIND[j.kind], `found ${date(j.found_at)}`].filter(Boolean).join(" · ")}</p>
              {#if j.reason}<p class="small">{j.reason}</p>{/if}</div>
            {#if j.assessment}<details><summary>Why this score</summary><div class="fit"><Fit a={j.assessment} /></div></details>{/if}
            {#if j.status === "needs_description"}
              <textarea aria-label="Job description" placeholder="Paste the job description" value={pasted[j.id] ?? ""} oninput={(e) => (pasted[j.id] = e.currentTarget.value)}></textarea>
            {/if}
            <div class="row">
              {#if j.status === "needs_description"}<button class="main" disabled={!pasted[j.id]?.trim()} onclick={() => act(post(`/${j.id}/score`, { description: pasted[j.id] }), "It will be scored", refresh)}>Score it</button>{/if}
              {#if j.status === "filtered"}<button onclick={() => act(post(`/${j.id}/score`), "It will be scored", refresh)}>Score it anyway</button>{/if}
              <button class={j.status === "recommended" ? "main" : ""} onclick={() => act(post(`/${j.id}/approve`, { allowRepeat: j.status === "duplicate" }), "The agent will prepare this application", refresh)}>{j.status === "duplicate" ? "It's a different job, apply" : "Prepare application"}</button>
              {#if j.status === "recommended" || j.status === "new"}<button aria-pressed={Boolean(j.priority)} onclick={() => act(post(`/${j.id}/priority`, { on: !j.priority }), "", refresh)}>{j.priority ? "Prioritized" : "Prioritize"}</button>{/if}
              {#if j.status !== "dismissed"}<button onclick={() => act(post(`/${j.id}/dismiss`), "", refresh)}>Dismiss</button>{/if}
            </div>
          </div>
        </li>
      {/each}
    </ul>
  {/snippet}
</Load>
<style>
  .job { display: grid; grid-template-columns: 56px minmax(0, 1fr); }
  .score { font: 600 26px/1.1 var(--serif); }
  .fit { padding-top: 12px; }
  [aria-pressed=true] { border-color: var(--accent); }
</style>
