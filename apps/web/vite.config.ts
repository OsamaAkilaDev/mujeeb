import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const engine = process.env.ENGINE_URL ?? "http://127.0.0.1:8787";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // The engine Worker serves the build as its static assets.
  build: { outDir: "../engine/public", emptyOutDir: true },
  server: {
    port: 5173,
    proxy: { "/health": engine, "/v1": engine, "/conversations": { target: engine, ws: true } },
  },
});
