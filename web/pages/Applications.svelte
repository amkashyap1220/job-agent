<script lang="ts">
  import Load from "../Load.svelte";
  import Status from "../Status.svelte";
  import { api, date, route, STATUS } from "../lib.svelte";
  interface A { id: number; status: string; created_at: number; submitted_at: number | null; by_hand: number; company: string; title: string; score: number | null; resume: string | null }
  type Key = "company" | "title" | "date" | "score" | "status";
  let search = $state(""), show = $state(route.now.query.get("show") ?? ""), by = $state<Key>("date"), down = $state(true);
  const cols: [Key, string][] = [["company", "Company"], ["title", "Position"], ["date", "Date"], ["score", "Score"], ["status", "Status"]];
  const val = (a: A, k: Key) => (k === "date" ? a.submitted_at ?? a.created_at : k === "status" ? STATUS[a.status]!.name : a[k] ?? -1);
  const groups: Record<string, string[]> = { waiting: ["submitted", "assessment", "interview"], you: ["sign_in", "needs_input", "awaiting_approval", "filled", "manual", "unverified"] };
  function rows(all: A[]) {
    const q = search.trim().toLowerCase();
    return all.filter((a) => (!q || `${a.company} ${a.title}`.toLowerCase().includes(q)) && (!show || (groups[show] ?? [show]).includes(a.status)))
      .sort((a, b) => { const x = val(a, by), y = val(b, by); return (typeof x === "string" ? x.localeCompare(y as string) : x - (y as number)) * (down ? -1 : 1); });
  }
  const sort = (k: Key) => { if (by === k) down = !down; else { by = k; down = k === "date" || k === "score"; } };
</script>
<Load load={() => api<A[]>("/applications")}>
  {#snippet children(all: A[])}
    {const list = $derived(rows(all))}
    <div class="filters">
      <input type="search" placeholder="Search company or position" aria-label="Search" bind:value={search}>
      <select aria-label="Show" bind:value={show}><option value="">All statuses</option><option value="you">Needs you</option><option value="waiting">Awaiting response</option>{#each Object.entries(STATUS) as [k, s]}<option value={k}>{s.name}</option>{/each}</select>
    </div>
    {#if !list.length}<p class="muted">{all.length ? "No applications match." : "No applications yet. Approve a job in Job discovery to start one, or connect Gmail in Settings to find the ones you sent yourself."}</p>
    {:else}<div class="scroll"><table>
      <thead><tr>{#each cols as [k, name]}<th aria-sort={by === k ? (down ? "descending" : "ascending") : undefined}><button onclick={() => sort(k)}>{name}{by === k ? (down ? " ↓" : " ↑") : ""}</button></th>{/each}<th>Resume</th></tr></thead>
      <tbody>{#each list as a (a.id)}<tr><td>{a.company}</td><td><a href="#/applications/{a.id}">{a.title}</a>{#if a.by_hand}{" "}<span class="muted small">(applied yourself)</span>{/if}</td><td class="num">{date(a.submitted_at ?? a.created_at)}</td><td class="num">{a.score ?? "–"}</td><td><Status value={a.status} /></td><td class="muted">{a.resume ?? "–"}</td></tr>{/each}</tbody>
    </table></div>{/if}
  {/snippet}
</Load>
<style>.filters { display: grid; gap: 12px; grid-template-columns: minmax(0, 1fr) minmax(0, 200px); }</style>
