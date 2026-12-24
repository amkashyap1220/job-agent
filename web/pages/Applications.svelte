<script lang="ts">
  import Load from "../Load.svelte";
  import Status from "../Status.svelte";
  import { api, date, route, STATUS } from "../lib.svelte";
  interface A { id: number; status: string; created_at: number; submitted_at: number | null; last_email: number | null; company: string; title: string }
  type Key = "company" | "title" | "date" | "email" | "status";
  let search = $state(""), show = $state(route.now.query.get("show") ?? ""), by = $state<Key>("date"), down = $state(true);
  const cols: [Key, string][] = [["company", "Company"], ["title", "Position"], ["date", "Applied"], ["email", "Last email"], ["status", "Status"]];
  const val = (a: A, k: Key) => (k === "date" ? a.submitted_at ?? a.created_at : k === "email" ? a.last_email ?? 0 : k === "status" ? STATUS[a.status]?.name ?? a.status : a[k]);
  const groups: Record<string, string[]> = { waiting: ["submitted", "assessment", "interview"] };
  function rows(all: A[]) {
    const q = search.trim().toLowerCase();
    return all.filter((a) => (!q || `${a.company} ${a.title}`.toLowerCase().includes(q)) && (!show || (groups[show] ?? [show]).includes(a.status)))
      .sort((a, b) => { const x = val(a, by), y = val(b, by); return (typeof x === "string" ? x.localeCompare(y as string) : x - (y as number)) * (down ? -1 : 1); });
  }
  const sort = (k: Key) => { if (by === k) down = !down; else { by = k; down = k === "date" || k === "email"; } };
</script>
<Load load={() => api<A[]>("/applications")}>
  {#snippet children(all: A[])}
    {const list = $derived(rows(all))}
    <div class="filters">
      <input type="search" placeholder="Search company or position" aria-label="Search" bind:value={search}>
      <select aria-label="Show" bind:value={show}><option value="">All statuses</option><option value="waiting">Awaiting response</option>{#each Object.entries(STATUS) as [k, s]}<option value={k}>{s.name}</option>{/each}</select>
    </div>
    {#if !list.length}<p class="muted">{all.length ? "No applications match." : "No applications yet. Connect Gmail in Settings to find the ones you sent."}</p>
    {:else}<div class="scroll"><table>
      <thead><tr>{#each cols as [k, name]}<th aria-sort={by === k ? (down ? "descending" : "ascending") : undefined}><button onclick={() => sort(k)}>{name}{by === k ? (down ? " ↓" : " ↑") : ""}</button></th>{/each}</tr></thead>
      <tbody>{#each list as a (a.id)}<tr><td>{a.company}</td><td><a href="#/applications/{a.id}">{a.title}</a></td><td class="num">{date(a.submitted_at ?? a.created_at)}</td><td class="num">{date(a.last_email)}</td><td><Status value={a.status} /></td></tr>{/each}</tbody>
    </table></div>{/if}
  {/snippet}
</Load>
<style>.filters { display: grid; gap: 12px; grid-template-columns: minmax(0, 1fr) minmax(0, 200px); }</style>
