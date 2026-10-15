import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        // Keep the Markdown pipeline in its own chunk: it is a large, rarely
        // changing dependency and should not invalidate the app bundle cache.
        manualChunks: {
          react: ["react", "react-dom", "react-dom/client"],
          markdown: ["react-markdown", "remark-gfm"],
        },
      },
    },
  },
  server: {
    host: "0.0.0.0",
    port: 5173,
    proxy: {
      "/api": {
        target: process.env.API_PROXY_TARGET ?? "http://localhost:3001",
        changeOrigin: true,
      },
    },
  },
});
