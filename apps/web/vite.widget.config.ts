import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The embeddable chat: one self-contained /widget.js (fonts inlined), built after the page.
export default defineConfig({
  plugins: [react()],
  define: { "process.env.NODE_ENV": '"production"' },
  publicDir: false,
  build: {
    outDir: "../engine/public",
    emptyOutDir: false,
    lib: {
      entry: "src/widget/main.tsx",
      name: "MujeebWidget",
      formats: ["iife"],
      fileName: () => "widget.js",
    },
  },
});
