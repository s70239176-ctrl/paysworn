import { defineConfig } from "vite";

// Onboarding app. Built to ../dist/app and served at /app/ next to the proof page (see scripts/build-site.mjs).
// The shared ../agent folder (logo, ERC-8004 card) is the public dir, so "/paysworn.svg" resolves under the
// app's base in dev and in the build without duplicating the file.
export default defineConfig({
  root: import.meta.dirname,
  base: "/app/",
  publicDir: "../agent",
  envPrefix: "VITE_",
  server: { port: 5182, host: "127.0.0.1", strictPort: true },
  build: { outDir: "../dist/app", emptyOutDir: true, target: "es2022", chunkSizeWarningLimit: 1200 },
});
