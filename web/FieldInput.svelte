<script lang="ts">
  import type { Field } from "../src/schema";
  let { field, value = $bindable() }: { field: Field; value: string | string[] } = $props();
  const list = $derived(Array.isArray(value) ? value : []);
</script>
{#if field.type === "multiselect"}
  <div class="stack" role="group" aria-label={field.label}>{#each field.options as o}<label class="check"><input type="checkbox" checked={list.includes(o)} onchange={(e) => (value = e.currentTarget.checked ? [...list, o] : list.filter((x) => x !== o))}>{o}</label>{/each}</div>
{:else if field.options.length}
  <select aria-label={field.label} bind:value><option value="" disabled>Choose…</option>{#each field.options as o}<option>{o}</option>{/each}</select>
{:else if field.type === "checkbox"}
  <select aria-label={field.label} bind:value><option value="" disabled>Choose…</option><option value="Yes">Yes, tick the box</option><option value="No">No, leave it empty</option></select>
{:else if field.type === "textarea"}<textarea aria-label={field.label} rows="6" bind:value></textarea>
{:else}<input aria-label={field.label} bind:value>{/if}
