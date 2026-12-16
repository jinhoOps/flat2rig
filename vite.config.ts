import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
export default defineConfig({
  base: "./",
  plugins: [react()],
  clearScreen: false,
  server: {
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
    // Large evaluation outputs, the Rust crate and reference art are not app sources.
    watch: { ignored: ["**/artifacts/**", "**/src-tauri/**", "**/ref/**", "**/tools/**"] },
  },
  // Old copies of the suite live under artifacts/; only the tracked tests count.
  test: { include: ["tests/**/*.test.{ts,tsx}"] },
  optimizeDeps: { entries: ["index.html", "brand.html", "landing.html", "start.html"] },
  build: {
    target: "es2022",
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      input: { main: "index.html", brand: "brand.html", landing: "landing.html", start: "start.html" },
    },
  },
});
