import { defineConfig } from "vitest/config";
import swc from "unplugin-swc";

// SWC emits decorator metadata, which NestJS dependency injection needs.
export default defineConfig({
  plugins: [swc.vite({ module: { type: "es6" } })],
  test: { include: ["test/**/*.test.ts"], testTimeout: 20000, hookTimeout: 20000 },
});
