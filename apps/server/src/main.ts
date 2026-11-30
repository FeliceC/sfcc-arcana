import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import fastifyCookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { AppModule } from "./app.module";
import { LiveService } from "./live/live.service";
import { megabytesFromEnv } from "./common/env";

async function bootstrap() {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ logger: false, trustProxy: true, bodyLimit: 1_048_576 }),
  );
  // Values edited by hand may be large: only the changeset item routes accept up to ARCANA_BODY_MAX_MB.
  const valueBodyMax = megabytesFromEnv("ARCANA_BODY_MAX_MB", 10);
  app.getHttpAdapter().getInstance().addHook("onRoute", (route: { url: string; method: string | string[]; bodyLimit?: number }) => {
    if (/^\/api\/changesets\/:id\/items$/.test(route.url)) route.bodyLimit = valueBodyMax;
  });
  app.enableShutdownHooks();
  app.setGlobalPrefix("api");
  await app.register(fastifyCookie);
  // Imports arrive as the raw file (a site export zip or one XML), up to ARCANA_IMPORT_MAX_MB.
  const importMax = megabytesFromEnv("ARCANA_IMPORT_MAX_MB", 50);
  app.getHttpAdapter().getInstance().addContentTypeParser(
    ["application/zip", "application/x-zip-compressed", "application/xml", "text/xml", "application/octet-stream"],
    { parseAs: "buffer", bodyLimit: importMax },
    (_req: unknown, body: Buffer, done: (err: Error | null, body?: Buffer) => void) => done(null, body),
  );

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

  // Presence and live updates: a WebSocket on the same port, at /api/live. After every successful write,
  // browsers are told which topics to refetch (no data travels on the socket).
  const live = app.get(LiveService);
  live.attach(app.getHttpServer());
  app.getHttpAdapter().getInstance().addHook("onResponse", (req, reply, done) => {
    if (reply.statusCode < 400 && req.url.startsWith("/api/")) live.changed(LiveService.topicsFor(req.method, req.url));
    done();
  });

  await app.listen(Number(process.env.PORT ?? 7341), "0.0.0.0");
}

void bootstrap();
