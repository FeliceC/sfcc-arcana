import { eq } from "drizzle-orm";
import type { Database } from "../db/types";
import { secretBlobs } from "../db/schema";
import { decryptSecret, encryptSecret, type Keyring, type SecretBlob } from "./secrets";

/** Stores a new encrypted value and removes the one it replaces; returns the new blob's id. */
export async function replaceStoredSecret(db: Database, keyring: Keyring, aad: string, value: string, previousId: string | null): Promise<string> {
  const [blob] = await db.insert(secretBlobs).values(encryptSecret(value, keyring, aad)).returning();
  if (previousId) await db.delete(secretBlobs).where(eq(secretBlobs.id, previousId));
  return blob!.id;
}

export async function readStoredSecret(db: Database, keyring: Keyring, aad: string, id: string | null): Promise<string | undefined> {
  if (!id) return undefined;
  const [blob] = await db.select().from(secretBlobs).where(eq(secretBlobs.id, id));
  return blob ? decryptSecret(blob as SecretBlob, keyring, aad) : undefined;
}
