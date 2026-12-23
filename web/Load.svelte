<script lang="ts" generics="T">
  import type { Snippet } from "svelte";
  let { load, children }: { load: () => Promise<T>; children: Snippet<[T, () => Promise<void>]> } = $props();
  let data = $state.raw<T>(), error = $state("");
  const refresh = async () => { try { data = await load(); error = ""; } catch (e) { error = (e as Error).message; } };
  refresh();
</script>
{#if error && data === undefined}<p>{error} <button onclick={refresh}>Try again</button></p>
{:else if data === undefined}<p class="muted">Loading…</p>
{:else}{@render children(data, refresh)}{/if}
