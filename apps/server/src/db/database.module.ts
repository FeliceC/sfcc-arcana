import { Global, Inject, Logger, Module, type OnApplicationShutdown } from "@nestjs/common";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { join } from "node:path";
import * as schema from "./schema";

import { DB, SQL } from "./tokens";
export { DB, SQL };
export type { Database } from "./types";

@Global()
@Module({
  providers: [
    {
      provide: SQL,
      useFactory: () => {
        const url = process.env.DATABASE_URL;
        if (!url) throw new Error("DATABASE_URL is not set");
        // Drizzle parses json/jsonb itself: if the driver parsed them too, a string value that happens to be valid JSON
        // ("5", "true", '[{"ID":…}]', common in SFCC preferences) would come back as a number, boolean or object.
        return postgres(url, { max: 10, types: { jsonText: { to: 114, from: [114, 3802], serialize: (v: string) => v, parse: (v: string) => v } } });
      },
    },
    {
      provide: DB,
      inject: [SQL],
      useFactory: async (sql: postgres.Sql) => {
        const db = drizzle(sql, { schema });
        if (process.env.ARCANA_SKIP_MIGRATIONS !== "true") {
          const folder = process.env.ARCANA_MIGRATIONS_DIR ?? join(__dirname, "..", "..", "drizzle");
          await migrate(db, { migrationsFolder: folder });
          new Logger("Database").log("Migrations applied");
        }
        return db;
      },
    },
  ],
  exports: [DB],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(SQL) private readonly sql: postgres.Sql) {}
  async onApplicationShutdown() {
    await this.sql.end({ timeout: 5 });
  }
}
