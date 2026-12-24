<script lang="ts">
  import Fit from "../Fit.svelte";
  import Load from "../Load.svelte";
  import { act, api, date, KIND, pay, safe } from "../lib.svelte";
  import type { Assessment } from "../../src/schema";
  interface J { id: number; company: string; title: string; location: string; salary_min: number | null; salary_max: number | null; url: string; kind: string; status: string; reason: string | null; score: number | null; assessment: Assessment | null; priority: number; found_at: number }
  const tabs: [string, string, string[]][] = [["decide", "To decide", ["recommended", "needs_description"]], ["saved", "Want to apply", ["saved"]], ["waiting", "Waiting for a score", ["new", "scoring"]], ["other", "Not a match", ["low_match", "filtered", "duplicate", "dismissed"]]];
  let tab = $state("decide"), adding = $state(false), pasted = $state<Record<number, string>>({}), site = $state("");
  const blank = { url: "", company: "", title: "", location: "", description: "", alreadyApplied: false };
  let job = $state({ ...blank });
  /** An alert names the site it came from by its link */
  const from = (j: J) => { if (j.kind !== "alert" && j.kind !== "manual") return KIND[j.kind] ?? j.kind; const host = safe(j.url) ? new URL(j.url).hostname : ""; return [["linkedin.", "LinkedIn"], ["indeed.", "Indeed"], ["ziprecruiter.", "ZipRecruiter"], ["glassdoor.", "Glassdoor"], ["dice.", "Dice"], ["monster.", "Monster"], ["builtin", "Built In"], ["wellfound.", "Wellfound"]].find(([h]) => host.includes(h!))?.[1] ?? KIND[j.kind]!; };
  const post = (path: string, data: unknown = {}) => () => api(`/jobs${path}`, "POST", data);
</script>
<Load load={() => api<J[]>("/jobs")}>
  {#snippet children(all: J[], refresh)}
    {const list = $derived(all.filter((j) => tabs.find((t) => t[0] === tab)![2].includes(j.status) && (!site || from(j) === site)))}
    {const sites = $derived([...new Set(all.map(from))].sort())}
    <div class="row between">
      <div class="row" role="group" aria-label="Show">{#each tabs as [k, name, statuses]}<button aria-pressed={tab === k} onclick={() => (tab = k)}>{name} <span class="muted">&nbsp;{all.filter((j) => statuses.includes(j.status)).length}</span></button>{/each}</div>
      <select class="auto" aria-label="Site" bind:value={site}><option value="">All sites</option>{#each sites as x}<option>{x}</option>{/each}</select>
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
    {#if !list.length}<p class="muted">{tab === "decide" ? "Nothing to decide right now. New jobs are added here as they are found." : tab === "saved" ? "Jobs you want to apply to are kept here." : "Nothing here."}</p>{/if}
    <ul class="list">
      {#each list as j (j.id)}
        <li class="job">
          <div class={["score", { muted: j.score === null }]}>{j.score ?? "–"}</div>
          <div class="stack">
            <div><h2>{#if safe(j.url)}<a href={safe(j.url)} target="_blank" rel="noreferrer">{j.title}</a>{:else}{j.title}{/if}</h2>
              <p>{j.company}</p><p class="muted small">{[j.location, pay(j.salary_min, j.salary_max), from(j), `found ${date(j.found_at)}`].filter(Boolean).join(" · ")}</p>
              {#if j.reason}<p class="small">{j.reason}</p>{/if}</div>
            {#if j.assessment}<details><summary>Why this score</summary><div class="fit"><Fit a={j.assessment} /></div></details>{/if}
            {#if j.status === "needs_description" || (j.status === "saved" && j.score === null)}
              <details><summary>Have it scored</summary><div class="stack fit"><textarea aria-label="Job description" placeholder="Paste the job description" value={pasted[j.id] ?? ""} oninput={(e) => (pasted[j.id] = e.currentTarget.value)}></textarea><div><button disabled={!pasted[j.id]?.trim()} onclick={() => act(post(`/${j.id}/score`, { description: pasted[j.id] }), "It will be scored", refresh)}>Score it</button></div></div></details>
            {/if}
            <div class="row">
              {#if ["recommended", "needs_description"].includes(j.status)}<button class="main" onclick={() => act(post(`/${j.id}/save`, { on: true }), "Moved to Want to apply", refresh)}>I want to apply</button>{/if}
              {#if safe(j.url)}<a class="btn" href={safe(j.url)} target="_blank" rel="noreferrer">Open the job</a>{/if}
              <button class={j.status === "saved" ? "main" : ""} onclick={() => act(post(`/${j.id}/applied`), "Added to your applications", refresh)}>I applied</button>
              {#if j.status === "saved"}<button onclick={() => act(post(`/${j.id}/save`, { on: false }), "", refresh)}>Decide later</button>{/if}
              {#if j.status === "filtered"}<button onclick={() => act(post(`/${j.id}/score`), "It will be scored", refresh)}>Score it anyway</button>{/if}
              {#if j.status !== "dismissed"}<button onclick={() => act(post(`/${j.id}/dismiss`), "", refresh)}>Not interested</button>{/if}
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
  .auto { width: auto; }
  [aria-pressed=true] { border-color: var(--accent); }
</style>
