import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import * as schema from "../src/db/schema";
import type { Database } from "../src/db/types";
import type { Keyring } from "../src/crypto/secrets";
import { AuditService } from "../src/audit/audit.service";
import { AuthService } from "../src/auth/auth.service";
import { TwoFactorService } from "../src/auth/two-factor.service";
import { PermissionsService } from "../src/permissions/permissions.service";
import { ChangesetsService } from "../src/changesets/changesets.service";
import { SuggestionsService } from "../src/changesets/suggestions.service";
import { ValuesService } from "../src/values/values.service";
import { DemoService } from "../src/demo/demo.service";

export async function makeApp() {
  // Same as in DatabaseModule: Drizzle parses json/jsonb, the driver must not parse them first.
  const client = new PGlite({ parsers: { 114: (v: string) => v, 3802: (v: string) => v } });
  const db = drizzle(client, { schema }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: join(__dirname, "..", "drizzle") });
  const keyring: Keyring = { current: 1, keys: new Map([[1, randomBytes(32)]]) };
  const audit = new AuditService(db);
  const perms = new PermissionsService(db);
  const changesets = new ChangesetsService(db, keyring, perms, audit);
  const twoFactor = new TwoFactorService(db, keyring, audit);
  return {
    db, keyring, audit, perms, twoFactor,
    auth: new AuthService(db, audit, twoFactor),
    changesets,
    suggestions: new SuggestionsService(db, changesets, perms, audit),
    values: new ValuesService(db, keyring, perms, audit),
    demo: new DemoService(db),
    close: () => client.close(),
  };
}