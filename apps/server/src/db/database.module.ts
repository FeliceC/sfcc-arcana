import { Global, Inject, Logger, Module, type OnApplicationShutdown } from "@nestjs/common";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { join } from "node:path";
import * as schema from "./schema";

export const DB = Symbol("DB");
export const SQL = Symbol("SQL");
export type Database = PostgresJsDatabase<typeof schema>;

@Global()
@Module({
  providers: [
    {
      provide: SQL,
      useFactory: () => {
        const url = process.env.DATABASE_URL;
        if (!url) throw new Error("DATABASE_URL is not set");
        return postgres(url, { max: 10 });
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
