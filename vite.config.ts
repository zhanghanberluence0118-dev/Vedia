import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  clearScreen: false,
  // The error-recovery and project sheets have their own lazy entries. Keep
  // their shared React runtime cacheable across application updates, except
  // for the intentionally self-contained, offline HTML build.
  build:
    mode === "example"
      ? {}
      : {
          rollupOptions: {
            output: { manualChunks: { runtime: ["react", "react-dom", "zustand", "immer"] } },
          },
        },
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
}));
