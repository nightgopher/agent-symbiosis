import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@shared": resolve(__dirname, "../../packages/shared/src"),
    },
  },
  server: {
    port: 5800,
    proxy: {
      "/api": "http://localhost:8800",
    },
  },
});
