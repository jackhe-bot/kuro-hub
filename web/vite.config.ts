import { fileURLToPath, URL } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const backendTarget = process.env.KURO_BACKEND_URL || "http://127.0.0.1:8787";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": { target: backendTarget, changeOrigin: true },
      "/ws": { target: backendTarget, ws: true, changeOrigin: true },
      "/assets": { target: backendTarget, changeOrigin: true },
      "/iconhub-embed": { target: backendTarget, changeOrigin: true },
      "/healthz": { target: backendTarget, changeOrigin: true },
      "/livez": { target: backendTarget, changeOrigin: true },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/react/") || id.includes("node_modules/react-dom/")) {
            return "vendor-react";
          }
          if (id.includes("node_modules/@ui-sdk/") || id.includes("node_modules/@xstate/")) {
            return "vendor-ui-sdk";
          }
          if (id.includes("node_modules/@phosphor-icons/")) {
            return "vendor-icons";
          }
          return undefined;
        },
      },
    },
  },
});
