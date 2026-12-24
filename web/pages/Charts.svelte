<script lang="ts">
  import Chart from "../Chart.svelte";
  import Load from "../Load.svelte";
  import { api, date, STATUS } from "../lib.svelte";
  interface A { id: number; status: string; at: number; stages: string | null; answered_at: number | null }
  interface S { applications: A[]; emails: { at: number; direction: "in" | "out" }[] }
  const DAY = 86_400_000, WEEKS = 12;
  /** Mondays, the oldest first */
  const mondays = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return Array.from({ length: WEEKS }, (_, i) => { const x = new Date(d); x.setDate(x.getDate() - 7 * (WEEKS - 1 - i)); return x.getTime(); }); })();
  const weekly = (times: number[]) => mondays.map((m, i) => times.filter((t) => t >= m && t < (mondays[i + 1] ?? Infinity)).length);
  const share = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}% of all` : "");
  const reached = (a: A, ...stages: string[]) => stages.some((s) => a.status === s || (a.stages ?? "").split(",").includes(s));
  function build({ applications: apps, emails }: S) {
    const n = apps.length, stage = (name: string, ...s: string[]) => { const v = s.length ? apps.filter((a) => reached(a, ...s)).length : n; return { name, values: [v], note: s.length ? share(v, n) : "" }; };
    const waits = apps.flatMap((a) => (a.answered_at && a.answered_at >= a.at ? [(a.answered_at - a.at) / DAY] : [])).sort((x, y) => x - y);
    const band = (name: string, lo: number, hi: number) => ({ name, values: [waits.filter((w) => w >= lo && w < hi).length] });
    const got = weekly(emails.filter((e) => e.direction === "in").map((e) => e.at)), sent = weekly(emails.filter((e) => e.direction === "out").map((e) => e.at)), sends = weekly(apps.map((a) => a.at));
    return {
      n, answered: apps.filter((a) => a.answered_at).length, median: waits.length ? Math.round(waits[Math.floor(waits.length / 2)]!) : null,
      funnel: [stage("Applied"), stage("Heard back", "assessment", "interview", "offer", "rejected"), stage("Assessment", "assessment"), stage("Interview", "interview"), stage("Offer", "offer")],
      now: Object.entries(STATUS).map(([k, s]) => ({ name: k === "submitted" ? "No answer yet" : k === "stale" ? "Quiet for 45 days" : s.name, values: [apps.filter((a) => a.status === k).length] })).filter((r) => r.values[0]),
      weeks: mondays.map((m, i) => ({ name: date(m), values: [sends[i]!] })), mail: mondays.map((m, i) => ({ name: date(m), values: [got[i]!, sent[i]!] })),
      waits: [band("Within a week", 0, 7), band("1 to 2 weeks", 7, 14), band("2 to 4 weeks", 14, 28), band("Longer", 28, Infinity)],
    };
  }
</script>
<Load load={() => api<S>("/stats")}>
  {#snippet children(s: S)}
    {const d = $derived(build(s))}
    {#if !d.n}<p class="muted">Charts appear once there are applications.</p>{:else}
      <dl class="facts"><div><dt>Applications</dt><dd>{d.n}</dd></div><div><dt>Heard back</dt><dd>{Math.round((d.answered / d.n) * 100)}%</dd></div><div><dt>Typical wait for an answer</dt><dd>{d.median === null ? "–" : d.median === 1 ? "1 day" : `${d.median} days`}</dd></div></dl>
      <div class="charts">
        <Chart title="How far applications got" about="Automatic confirmations don't count as hearing back." series={["Applications"]} rows={d.funnel} />
        <Chart title="Where they stand now" series={["Applications"]} rows={d.now} />
        <Chart title="Applications per week" about="Weeks start on Monday." series={["Applications"]} rows={d.weeks} kind="columns" />
        <Chart title="Job emails per week" about="Weeks start on Monday." series={["Received", "Sent by you"]} rows={d.mail} kind="columns" />
        <Chart title="Wait for the first answer" about="Only applications that got one." series={["Applications"]} rows={d.waits} />
      </div>
    {/if}
  {/snippet}
</Load>
<style>
  .facts { display: flex; flex-wrap: wrap; gap: 16px 48px; } dt { color: var(--muted); font-size: 13px; } dd { font: 600 32px/1.1 var(--serif); }
  .charts { display: grid; gap: 20px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 380px), 1fr)); }
</style>
