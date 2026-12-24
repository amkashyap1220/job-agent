<script lang="ts">
  import { api, open, route, toast } from "./lib.svelte";
  import Actions from "./pages/Actions.svelte";
  import Activity from "./pages/Activity.svelte";
  import Application from "./pages/Application.svelte";
  import Charts from "./pages/Charts.svelte";
  import Email from "./pages/Email.svelte";
  import Applications from "./pages/Applications.svelte";
  import Discovery from "./pages/Discovery.svelte";
  import Overview from "./pages/Overview.svelte";
  import Profile from "./pages/Profile.svelte";
  import Schedule from "./pages/Schedule.svelte";
  import Settings from "./pages/Settings.svelte";

  const pages = { overview: ["Overview", Overview], actions: ["Action required", Actions], schedule: ["Schedule", Schedule], jobs: ["Recommended jobs", Discovery], applications: ["Applications", Applications], email: ["Email", Email], charts: ["Charts", Charts], activity: ["Activity", Activity], profile: ["Resume and profile", Profile], settings: ["Settings", Settings] } as const;
  const key = $derived((route.now.page in pages ? route.now.page : "overview") as keyof typeof pages);
  const Page = $derived(pages[key][1]);

  $effect(() => { void route.now; api<unknown[]>("/actions").then((a) => (open.actions = a.length)).catch(() => {}); });
</script>

<svelte:head><title>{pages[key][0]} · Job tracker</title></svelte:head>
<div class="shell">
  <nav aria-label="Pages">
    <a class="home" href="/private/">Private projects</a>
    <ul>
      {#each Object.entries(pages) as [k, [name]]}
        <li><a href="#/{k}" aria-current={k === key ? "page" : undefined}>{name}{#if k === "actions" && open.actions}<span class="count">{open.actions}</span>{/if}</a></li>
      {/each}
    </ul>
    <form class="out" method="post" action="/lock"><button>Lock</button></form>
  </nav>
  <main>
    {#if key === "applications" && route.now.id}
      {#key route.now.id}<Application id={route.now.id} />{/key}
    {:else}
      <div class="page"><h1>{pages[key][0]}</h1><Page /></div>
    {/if}
  </main>
</div>
<div class={["toast", { bad: toast.bad }]} role="status">{toast.text}</div>

<style>
  .shell { display: grid; grid-template-columns: 220px minmax(0, 1fr); max-width: 1280px; margin: 0 auto; }
  nav { position: sticky; top: 0; height: 100vh; padding: 28px 20px; display: flex; flex-direction: column; gap: 24px; }
  .home { font: 600 18px var(--serif); text-decoration: none; }
  nav li a { display: flex; justify-content: space-between; padding: 7px 0; color: var(--muted); text-decoration: none; }
  nav li a:hover, nav li a[aria-current] { color: var(--ink); }
  nav li a[aria-current] { font-weight: 600; }
  .count { color: var(--you); font-weight: 600; font-variant-numeric: tabular-nums; }
  .out { margin-top: auto; }
  main { padding: 28px 28px 80px; min-width: 0; }
  .toast { position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); max-width: min(92vw, 560px); padding: 10px 16px; background: var(--ink); color: var(--night); border-radius: 2px; white-space: pre-wrap; }
  .toast.bad { background: #5c1f19; color: var(--ink); }
  .toast:empty { display: none; }
  @media (max-width: 800px) {
    .shell { grid-template-columns: minmax(0, 1fr); }
    nav { position: static; height: auto; padding: 16px 16px 0; gap: 12px; display: grid; grid-template-columns: 1fr auto; }
    nav ul { grid-column: 1 / -1; display: flex; gap: 18px; overflow-x: auto; border-bottom: 1px solid var(--rule); }
    nav li a { white-space: nowrap; gap: 6px; padding: 10px 0; }
    .out { margin: 0; order: -1; align-self: center; }
    .home { order: -2; }
    main { padding: 24px 16px 80px; }
  }
</style>
