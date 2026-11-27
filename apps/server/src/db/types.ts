import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type * as schema from "./schema";

/** Works with postgres-js in production and PGlite in tests. */
export type Database = PgDatabase<PgQueryResultHKT, typeof schema>;
export type InstanceType = (typeof schema.instanceType.enumValues)[number];
export type PermissionAction = (typeof schema.permissionAction.enumValues)[number];
