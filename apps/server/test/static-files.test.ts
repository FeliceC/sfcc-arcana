import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

// package.json forces a newer glob on @fastify/static than the one it asks for.
it("serves the web UI files that @fastify/static finds with glob", async () => {
  const root = mkdtempSync(join(tmpdir(), "arcana-web-"));
  const app = Fastify();
  try {
    mkdirSync(join(root, "assets"));
    writeFileSync(join(root, "index.html"), "<p>home</p>");
    writeFileSync(join(root, "assets", "index-abc.js"), "asset");
    await app.register(fastifyStatic, { root, prefix: "/", wildcard: false });

    expect((await app.inject("/")).body).toBe("<p>home</p>");
    expect((await app.inject("/assets/index-abc.js")).body).toBe("asset");
    expect((await app.inject("/assets/missing.js")).statusCode).toBe(404);
  } finally {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});
