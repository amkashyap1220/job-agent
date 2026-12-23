<script lang="ts">
  import { onDestroy } from "svelte";
  import { api, safe, say } from "./lib.svelte";
  let { account, done }: { account: number; done: () => Promise<unknown> } = $props();
  let message = $state(""), busy = $state(false), link = $state(""), timer: ReturnType<typeof setTimeout> | undefined, gone = false;

  async function look() {
    try {
      const s = await api<{ state: "open" | "signed_in" | "closed"; message: string }>(`/accounts/${account}/check`, "POST", {});
      if (gone) return;
      message = s.message;
      if (s.state === "signed_in") { say("Signed in. The agent carries on."); await done(); return; }
      if (s.state === "closed") { link = ""; return; }
    } catch (e) { message = (e as Error).message; }
    if (!gone) timer = setTimeout(look, 5000);
  }
  async function start() {
    // The tab is opened by the click itself, because browsers block one that opens later
    const tab = window.open("about:blank", "_blank");
    busy = true; message = "Opening the window. This takes up to a minute.";
    clearTimeout(timer);
    try {
      const url = safe((await api<{ url: string }>(`/accounts/${account}/window`, "POST", {})).url) ?? "";
      link = url;
      if (tab && url) { tab.opener = null; tab.location.replace(url); }
      message = "Press Create Account or Sign In in the window.";
      timer = setTimeout(look, 4000);
    } catch (e) { tab?.close(); message = (e as Error).message; }
    busy = false;
  }
  onDestroy(() => { gone = true; clearTimeout(timer); });
</script>
<div class="row"><button class="main" disabled={busy} onclick={start}>{link ? "Open the window again" : "Open the sign-in window"}</button>{#if link}<a href={link} target="_blank" rel="noreferrer">Go to the window</a>{/if}</div>
{#if message}<p role="status">{message}</p>{/if}
<p class="muted small">Already have an account there? Press Sign In in the window and use your own password, or Forgot Password. If the site shows a CAPTCHA or asks you to agree to its terms, that is yours to do too.</p>
