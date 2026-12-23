<script lang="ts">
  import Load from "../Load.svelte";
  import { api, date } from "../lib.svelte";
  interface R { sent: number; rows: { id: number; company: string; title: string; score: number | null; submitted_at: number; rejected_at: number | null; reached: number }[]; byScore: { band: string; sent: number; rejected: number; interviews: number }[] }
  const days = (r: R["rows"][number]) => (r.rejected_at ? Math.max(0, Math.round((r.rejected_at - r.submitted_at) / 864e5)) : null);
  const median = (n: number[]) => { const s = n.toSorted((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
  const pct = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0);
</script>
<Load load={() => api<R>("/rejections")}>
  {#snippet children(d: R)}
    {#if !d.sent}<p class="muted">Statistics appear once applications have been sent.</p>{:else}
      {const mid = $derived(median(d.rows.map(days).filter((x) => x !== null)))}
      <p class="lead">{d.rows.length} of {d.sent} applications were rejected ({pct(d.rows.length, d.sent)}%).{mid !== null ? ` Half of the rejections came within ${mid} days.` : ""} {d.rows.filter((r) => r.reached === 2).length} came after an interview.</p>
      <section><h2>By compatibility score</h2><div class="scroll"><table>
        <thead><tr><th>Score</th><th>Sent</th><th>Interviews</th><th>Rejected</th><th class="wide">Share rejected</th></tr></thead>
        <tbody>{#each d.byScore as b}<tr class="num"><td>{b.band}</td><td>{b.sent}</td><td>{b.interviews}</td><td>{b.rejected}</td><td><div class="share"><span class="track"><span style="width:{pct(b.rejected, b.sent)}%"></span></span>{pct(b.rejected, b.sent)}%</div></td></tr>{/each}</tbody>
      </table></div></section>
      {#if d.rows.length}<section><h2>Rejected applications</h2><div class="scroll"><table>
        <thead><tr><th>Company</th><th>Position</th><th>Score</th><th>Furthest stage</th><th>Applied</th><th>Rejected</th></tr></thead>
        <tbody>{#each d.rows as r}<tr class="num"><td>{r.company}</td><td><a href="#/applications/{r.id}">{r.title}</a></td><td>{r.score ?? "–"}</td><td>{["Applied", "Assessment", "Interview"][r.reached]}</td><td>{date(r.submitted_at)}</td><td>{date(r.rejected_at)}</td></tr>{/each}</tbody>
      </table></div></section>{/if}
    {/if}
  {/snippet}
</Load>
<style>
  .lead { max-width: 60ch; font-size: 17px; }
  .wide { width: 40%; }
  .share { display: grid; grid-template-columns: minmax(80px, 1fr) 44px; gap: 12px; align-items: center; }
  .track { height: 8px; background: var(--soft); border-radius: 0 4px 4px 0; overflow: hidden; }
  .track span { display: block; height: 100%; background: var(--accent); border-radius: 0 4px 4px 0; }
</style>
