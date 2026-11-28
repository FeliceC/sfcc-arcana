import { desc, eq } from "drizzle-orm";
import type { Database } from "../db/types";
import { preferenceValueVersions, secretBlobs } from "../db/schema";
import { decryptSecret, type Keyring, type SecretBlob } from "../crypto/secrets";
import { secretAad } from "../changesets/changesets.service";

/** Current value of every key of a site, secrets decrypted, keyed "definitionId|instanceType|locale". Keep it on the server. */
export async function currentValuesWithSecrets(db: Database, keyring: Keyring, siteId: string): Promise<Map<string, unknown>> {
  const rows = await db.select({ v: preferenceValueVersions, b: secretBlobs })
    .from(preferenceValueVersions)
    .leftJoin(secretBlobs, eq(secretBlobs.id, preferenceValueVersions.valueSecretId))
    .where(eq(preferenceValueVersions.siteId, siteId))
    .orderBy(desc(preferenceValueVersions.version));
  const out = new Map<string, unknown>();
  for (const { v, b } of rows) {
    let key = `${v.definitionId}|${v.instanceType}|${v.locale}`;
    if (out.has(key)) continue;
    out.set(key, b ? decryptSecret(b as SecretBlob, keyring, secretAad(v.siteId, v.definitionId, v.instanceType, v.locale)) : v.valuePlain);
  }
  return out;
}
