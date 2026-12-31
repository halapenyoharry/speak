import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  base: "/static/exo/",
  build: {
    outDir: "../static/exo",
    emptyOutDir: true,
  },
  server: {
    port: Number(process.env.PORT) || 2422,
    strictPort: true,
    host: true,
    allowedHosts: [".local", ".ts.net"],
    proxy: {
      "/api": "http://127.0.0.1:2421",
      "/outputs": "http://127.0.0.1:2421",
      "/root-outputs": "http://127.0.0.1:2421",
    },
  },
});
