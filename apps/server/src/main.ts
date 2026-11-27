import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import fastifyCookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { AppModule } from "./app.module";

async function bootstrap() {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ logger: false, trustProxy: true, bodyLimit: 1_048_576 }),
  );
  app.enableShutdownHooks();
  app.setGlobalPrefix("api");
  await app.register(fastifyCookie);

  // The web UI is built into apps/web/dist and served by the same process.
  const webDir = process.env.ARCANA_WEB_DIR ?? join(__dirname, "..", "..", "web", "dist");
  if (existsSync(webDir)) {
    await app.register(fastifyStatic, { root: webDir, prefix: "/", wildcard: false });
    // SPA fallback. API routes are more specific, so they always win over this one.
    app.getHttpAdapter().getInstance().get("/*", (req, reply) => {
      if (req.url.startsWith("/api/")) return reply.code(404).send({ statusCode: 404, message: "Not found" });
      return reply.sendFile("index.html");
    });
  }

  await app.listen(Number(process.env.PORT ?? 8080), "0.0.0.0");
}

void bootstrap();
