<script lang="ts">
  import type { Assessment } from "../src/schema";
  let { a }: { a: Assessment } = $props();
  const MET = { yes: ["✓", "Met"], partial: ["~", "Partly met"], no: ["✕", "Not met"] } as const;
</script>
<div class="stack">
  <p>{a.summary}</p>
  <ul class="stack small">
    {#each a.requirements as r}<li class="req"><span class={r.met} aria-label={MET[r.met][1]} title={MET[r.met][1]}>{MET[r.met][0]}</span><span>{r.requirement}{#if r.importance === "nice"}{" "}<span class="muted">(nice to have)</span>{/if}{#if r.evidence}<span class="muted block">“{r.evidence}”</span>{/if}</span></li>{/each}
  </ul>
  {#if a.concerns.length}<div><h3>Worth knowing</h3>{#each a.concerns as c}<p>{c}</p>{/each}</div>{/if}
</div>
<style>.req { display: grid; grid-template-columns: 20px minmax(0, 1fr); } .yes { color: var(--good); } .partial { color: var(--you); } .no { color: var(--bad); } .block { display: block; } .stack.small { gap: 8px; }</style>
