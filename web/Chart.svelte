<script lang="ts">
  /** Bars side by side in time (columns), or one per row (rows). Every value is also in the table below the chart. */
  interface Row { name: string; values: number[]; note?: string }
  let { title, about, series, rows, kind = "rows" }: { title: string; about?: string; series: string[]; rows: Row[]; kind?: "rows" | "columns" } = $props();
  const max = $derived(Math.max(1, ...rows.flatMap((r) => r.values)));
  // A round number at the top of the axis, with whole steps
  const step = $derived([1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 5000].find((s) => max / s <= 4) ?? max);
  const top = $derived(Math.ceil(max / step) * step), ticks = $derived(Array.from({ length: top / step + 1 }, (_, i) => i * step));
  const tip = (r: Row) => `${r.name}: ${r.values.map((v, i) => (series.length > 1 ? `${v} ${series[i]!.toLowerCase()}` : v)).join(", ")}${r.note ? ` (${r.note})` : ""}`;
  const every = $derived(Math.ceil(rows.length / 6));
</script>
<section class="chart" aria-label={title}>
  <div><h2>{title}</h2>{#if about}<p class="muted small">{about}</p>{/if}</div>
  {#if series.length > 1}<ul class="row small">{#each series as s, i}<li class="key"><i class="s{i}"></i>{s}</li>{/each}</ul>{/if}
  {#if kind === "rows"}
    <ul class="rows">{#each rows as r}<li><button class="mark" aria-label={tip(r)}><span class="name">{r.name}</span><span class="track"><span class="bar s0" style:width="{(r.values[0]! / max) * 100}%" hidden={!r.values[0]}></span><b>{r.values[0]}</b></span><span class="tip">{tip(r)}</span></button></li>{/each}</ul>
  {:else}
    <div class="plot">
      <div class="axis small" aria-hidden="true">{#each ticks as t}<span style:bottom="{(t / top) * 100}%">{t}</span>{/each}</div>
      <div class="area">
        {#each ticks as t}<i class="line" style:bottom="{(t / top) * 100}%"></i>{/each}
        <ul class="cols">{#each rows as r, i}<li><button class="mark" aria-label={tip(r)}>{#each r.values as v, k}<span class="col s{k}" style:height="{(v / top) * 100}%"></span>{/each}<span class={["tip", { left: i > rows.length / 2 }]}>{tip(r)}</span></button><span class={["when small", { off: (rows.length - 1 - i) % every !== 0 }]} aria-hidden="true">{r.name}</span></li>{/each}</ul>
      </div>
    </div>
  {/if}
  <details class="small"><summary>Show as a table</summary><div class="scroll"><table><thead><tr><th></th>{#each series as s}<th>{s}</th>{/each}</tr></thead><tbody>{#each rows as r}<tr><td>{r.name}{#if r.note}<span class="muted"> ({r.note})</span>{/if}</td>{#each r.values as v}<td class="num">{v}</td>{/each}</tr>{/each}</tbody></table></div></details>
</section>
<style>
  .chart { background: var(--paper); border: 1px solid var(--rule); border-radius: 2px; padding: 18px; align-content: start; }
  .s0 { background: #338ced; } .s1 { background: #e76624; }
  .key { display: flex; gap: 8px; align-items: center; } .key i { width: 10px; height: 10px; border-radius: 2px; }
  .mark { position: relative; border: 0; background: none; padding: 0; min-height: 0; cursor: default; border-radius: 0; font-weight: 400; }
  .rows { display: grid; gap: 2px; }
  .rows .mark { display: grid; grid-template-columns: 130px minmax(0, 1fr); gap: 12px; width: 100%; text-align: left; padding: 6px 0; align-items: center; }
  .rows .name { white-space: normal; } .track { display: flex; align-items: center; gap: 8px; padding-right: 32px; }
  .bar { height: 18px; min-width: 2px; border-radius: 0 4px 4px 0; } .track b { font-weight: 600; font-variant-numeric: tabular-nums; }
  .plot { display: grid; grid-template-columns: 28px minmax(0, 1fr); height: 200px; padding: 8px 0 24px; }
  .axis { position: relative; color: var(--muted); } .axis span { position: absolute; right: 8px; transform: translateY(50%); font-variant-numeric: tabular-nums; }
  .area { position: relative; } .line { position: absolute; inset-inline: 0; height: 1px; background: #262420; } .line:first-child { background: var(--rule); }
  .cols { position: absolute; inset: 0; display: flex; } .cols li { position: relative; flex: 1; min-width: 0; }
  .cols .mark { display: flex; align-items: flex-end; justify-content: center; gap: 2px; width: 100%; height: 100%; padding: 0 2px; }
  .col { flex: 1; max-width: 24px; border-radius: 4px 4px 0 0; }
  .when { position: absolute; top: 100%; left: 50%; transform: translateX(-50%); padding-top: 4px; color: var(--muted); white-space: nowrap; } .off { display: none; }
  .tip { position: absolute; z-index: 1; bottom: 100%; left: 0; padding: 6px 10px; background: var(--ink); color: var(--night); border-radius: 2px; font-size: 13px; white-space: nowrap; pointer-events: none; display: none; }
  @media (max-width: 600px) { .tip { white-space: normal; width: 150px; } } .cols .tip { bottom: auto; top: 0; left: 60%; } .cols .tip.left { left: auto; right: 60%; } .rows .tip { left: 142px; }
  .mark:hover .tip, .mark:focus-visible .tip { display: block; } .mark:hover [class*="s0"], .mark:hover [class*="s1"] { filter: brightness(1.15); }
</style>
