import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: { port: 7342, strictPort: true, proxy: { "/api": "http://localhost:7341" } },
  build: { outDir: "dist", emptyOutDir: true },
});
