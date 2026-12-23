import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vite";

// Files must sit under /jobs/, the only path this Worker answers at
export default defineConfig({
  root: "web",
  base: "/jobs/",
  plugins: [svelte()],
  build: { outDir: "../dist/jobs", emptyOutDir: true, modulePreload: { polyfill: false } },
});
