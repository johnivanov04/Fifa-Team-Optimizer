import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Run with `vite web` (root = web/). The API runs separately on 127.0.0.1:4127.
export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: { "/api": { target: "http://127.0.0.1:4127", changeOrigin: false } },
  },
  preview: { host: "127.0.0.1", port: 4173, strictPort: true },
  build: {
    outDir: "../dist-web",
    emptyOutDir: true,
    sourcemap: false,
    // Keep everything as local files: no inlined data URLs for scripts.
    assetsInlineLimit: 0,
  },
});
