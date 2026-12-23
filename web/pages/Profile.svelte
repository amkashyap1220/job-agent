<script lang="ts">
  import Load from "../Load.svelte";
  import { act, api, date } from "../lib.svelte";
  import type { HTMLInputAttributes } from "svelte/elements";
  import type { Profile } from "../../src/schema";
  interface D { profile: { value: Profile; confirmed: boolean } | null; reading: boolean; resumes: { id: number; label: string; file_name: string; is_default: number; created_at: number }[]; answers: { id: number; question: string; company: string; value: string | string[] }[] }
  let p = $state<Profile | null>(null), confirmed = $state(false), label = $state(""), file = $state<FileList>(), busy = $state(false);
  const load = async () => { const d = await api<D>("/profile"); p = d.profile?.value ?? null; confirmed = d.profile?.confirmed ?? false; return d; };
  const contact: [keyof Profile["contact"], string][] = [["firstName", "First name"], ["middleName", "Middle name (optional)"], ["lastName", "Last name"], ["preferredName", "Preferred name, if different"], ["email", "Email"], ["phone", "Phone"], ["linkedin", "LinkedIn"], ["github", "GitHub"], ["website", "Website"]];
  const mailing: [keyof Profile["contact"], string, HTMLInputAttributes["autocomplete"]][] = [["address1", "Address line 1", "address-line1"], ["address2", "Address line 2 (optional)", "address-line2"], ["city", "City", "address-level2"], ["state", "State", "address-level1"], ["zip", "ZIP code", "postal-code"], ["country", "Country", "country-name"]];
  const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);
  const tri = (v: boolean | null) => (v === null ? "" : v ? "yes" : "no"), untri = (s: string) => (s === "" ? null : s === "yes");
  async function upload(e: SubmitEvent, refresh: () => Promise<void>) {
    e.preventDefault();
    const form = new FormData(); form.set("file", file![0]!); form.set("label", label);
    busy = true; if (await act(() => api("/resumes", "POST", form), "Uploaded. Claude reads it next.", refresh)) { label = ""; file = undefined; } busy = false;
  }
</script>
{#snippet yesNo(name: string, get: () => boolean | null, set: (v: boolean | null) => void)}
  <label><span>{name}</span><select value={tri(get())} onchange={(e) => set(untri(e.currentTarget.value))}><option value="">Not set, ask me</option><option value="yes">Yes</option><option value="no">No</option></select></label>
{/snippet}
<Load {load}>
  {#snippet children(d: D, refresh)}
    <section><h2>Resumes</h2>
      {#if d.resumes.length}<ul class="list">{#each d.resumes as r (r.id)}<li class="row between"><span><a href="/private/jobs/api/resumes/{r.id}">{r.label}</a> <span class="muted small">{date(r.created_at)}{r.is_default ? ", used for new applications" : ""}</span></span>
        <span class="row">{#if !r.is_default}<button onclick={() => act(() => api(`/resumes/${r.id}/default`, "POST"), "", refresh)}>Use this one</button>{/if}<button onclick={() => act(() => api(`/resumes/${r.id}/read`, "POST"), "Claude will read it again", refresh)}>Read again</button><button onclick={() => confirm(`Delete “${r.label}”? The file is removed for good.`) && act(() => api(`/resumes/${r.id}`, "DELETE"), "Deleted", refresh)}>Delete</button></span></li>{/each}</ul>{/if}
      <form class="grid2 end" onsubmit={(e) => upload(e, refresh)}><label><span>Add a resume (PDF)</span><input type="file" accept="application/pdf" required bind:files={file}></label><label><span>Name for this version</span><input bind:value={label} placeholder="For example, Backend 2027"></label><div><button class="main" disabled={busy || !file?.length}>Upload</button></div></form>
      {#if d.reading}<p>Claude has not read your resume yet. Your profile appears here afterwards.</p>{/if}
    </section>
    {#if p}
      <form class="page" onsubmit={(e) => { e.preventDefault(); act(() => api("/profile", "PUT", $state.snapshot(p)), "Profile confirmed", refresh); }}>
        {#if !confirmed}<p class="panel">Check everything below. Applications only use what is written here, so correct mistakes and fill in what is missing, then confirm.</p>{/if}
        <section><h2>Contact</h2><div class="grid2">{#each contact as [k, name]}<label><span>{name}</span><input bind:value={p.contact[k]}></label>{/each}</div></section>
        <section><h2>Mailing address</h2><p class="muted">The street address and ZIP code are used only to fill in forms.</p><div class="grid2">{#each mailing as [k, name, autocomplete]}<label><span>{name}</span><input {autocomplete} bind:value={p.contact[k]}></label>{/each}</div></section>
        <section><h2>Work authorization and preferences</h2><div class="grid2">
          {@render yesNo("Authorized to work in the United States", () => p!.workAuthorization.authorizedInUs, (v) => (p!.workAuthorization.authorizedInUs = v))}
          {@render yesNo("Need visa sponsorship, now or later", () => p!.workAuthorization.needsSponsorship, (v) => (p!.workAuthorization.needsSponsorship = v))}
          {@render yesNo("18 or older", () => p!.workAuthorization.over18, (v) => (p!.workAuthorization.over18 = v))}
          {@render yesNo("Willing to relocate", () => p!.preferences.willingToRelocate, (v) => (p!.preferences.willingToRelocate = v))}
          <label><span>Salary expectation</span><input bind:value={p.preferences.salaryExpectation}></label><label><span>Earliest start date</span><input bind:value={p.preferences.startDate}></label><label><span>Notice period</span><input bind:value={p.preferences.noticePeriod} placeholder="For example, two weeks"></label><label><span>How you heard about the job</span><input bind:value={p.preferences.heardAbout} placeholder="For example, Company website"></label></div></section>
        <section><h2>Summary</h2><textarea aria-label="Summary" rows="3" bind:value={p.summary}></textarea></section>
        <section><div class="row between"><h2>Employment</h2><button type="button" onclick={() => p!.employment.unshift({ company: "", title: "", location: "", start: "", end: "", highlights: [] })}>Add job</button></div>
          {#each p.employment as e, i}<div class="panel stack"><div class="grid2"><label><span>Company</span><input required bind:value={e.company}></label><label><span>Title</span><input required bind:value={e.title}></label><label><span>Location</span><input bind:value={e.location}></label><label><span>Start</span><input bind:value={e.start}></label><label><span>End</span><input bind:value={e.end}></label></div><label><span>What you did, one per line</span><textarea rows="5" value={e.highlights.join("\n")} onchange={(x) => (e.highlights = lines(x.currentTarget.value))}></textarea></label><div><button type="button" onclick={() => p!.employment.splice(i, 1)}>Remove</button></div></div>{/each}</section>
        <section><div class="row between"><h2>Education</h2><button type="button" onclick={() => p!.education.push({ school: "", degree: "", field: "", start: "", end: "", details: "" })}>Add school</button></div>
          {#each p.education as e, i}<div class="panel stack"><div class="grid2"><label><span>School</span><input required bind:value={e.school}></label><label><span>Degree</span><input bind:value={e.degree}></label><label><span>Field</span><input bind:value={e.field}></label><label><span>Start</span><input bind:value={e.start}></label><label><span>End</span><input bind:value={e.end}></label><label><span>Details</span><input bind:value={e.details}></label></div><div><button type="button" onclick={() => p!.education.splice(i, 1)}>Remove</button></div></div>{/each}</section>
        <section><div class="row between"><h2>Projects</h2><button type="button" onclick={() => p!.projects.push({ name: "", description: "", link: "" })}>Add project</button></div>
          {#each p.projects as e, i}<div class="panel stack"><div class="grid2"><label><span>Name</span><input required bind:value={e.name}></label><label><span>Link</span><input bind:value={e.link}></label></div><label><span>Description</span><textarea bind:value={e.description}></textarea></label><div><button type="button" onclick={() => p!.projects.splice(i, 1)}>Remove</button></div></div>{/each}</section>
        <div class="grid2"><label><span>Skills, one per line</span><textarea rows="8" value={p.skills.join("\n")} onchange={(e) => (p!.skills = lines(e.currentTarget.value))}></textarea></label><label><span>Certifications, one per line</span><textarea rows="8" value={p.certifications.join("\n")} onchange={(e) => (p!.certifications = lines(e.currentTarget.value))}></textarea></label></div>
        <div><button class="main">{confirmed ? "Save profile" : "This is right, confirm it"}</button></div>
      </form>
    {/if}
    <section><h2>Remembered answers</h2><p class="muted">Used again when a form asks the same question.</p>
      {#if !d.answers.length}<p class="muted">None yet.</p>{/if}
      <ul class="list">{#each d.answers as a (a.id)}<li class="row between"><div class="answer"><h3>{a.question}</h3>{#if a.company}<p class="muted small">Only for {a.company}</p>{/if}<p class="pre">{Array.isArray(a.value) ? a.value.join(", ") : a.value}</p></div><button onclick={() => act(() => api(`/answers/${a.id}`, "DELETE"), "Forgotten", refresh)}>Forget</button></li>{/each}</ul>
    </section>
  {/snippet}
</Load>
<style>.end { align-items: end; } .answer { flex: 1; min-width: 0; }</style>
