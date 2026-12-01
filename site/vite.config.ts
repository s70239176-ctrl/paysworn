import { resolve } from "node:path";
import { defineConfig } from "vite";

// The public site: landing page at /, onboarding app at /app/, payee proof page at /proof/.
// The shared ../agent folder (logo, ERC-8004 registration files) is the public dir, so /paysworn.svg resolves
// in dev and in the build without duplicating the file.
export default defineConfig({
  root: import.meta.dirname,
  base: "/",
  publicDir: "../agent",
  envPrefix: "VITE_",
  server: { port: 5182, host: "127.0.0.1", strictPort: true, fs: { allow: [".."] } },
  preview: { port: 5182, host: "127.0.0.1", strictPort: true },
  build: {
    outDir: "../dist", emptyOutDir: true, target: "es2022", chunkSizeWarningLimit: 1500,
    rollupOptions: { input: {
      home: resolve(import.meta.dirname, "index.html"),
      app: resolve(import.meta.dirname, "app/index.html"),
      proof: resolve(import.meta.dirname, "proof/index.html"),
    } },
  },
});
