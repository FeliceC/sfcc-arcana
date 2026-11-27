import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { AppModule } from "./app.module";

async function bootstrap() {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ logger: false, trustProxy: true }),
  );
  app.enableShutdownHooks();
  app.setGlobalPrefix("api");
  await app.listen(Number(process.env.PORT ?? 8080), "0.0.0.0");
}

void bootstrap();
