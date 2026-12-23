<script lang="ts">
  import { STATUS } from "./lib.svelte";
  let { value }: { value: string } = $props();
  const s = $derived(STATUS[value] ?? { name: value, tone: "plain" });
</script>
<span class="status {s.tone}">{s.name}</span>
