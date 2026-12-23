import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vite";

// Files must sit under /private/jobs/, the address the website passes on to this Worker
export default defineConfig({
  root: "web",
  base: "/private/jobs/",
  plugins: [svelte()],
  build: { outDir: "../dist/private/jobs", emptyOutDir: true, modulePreload: { polyfill: false } },
});
