import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";
import { parseKey, type Keyring } from "../crypto/secrets";

export interface MasterKeyResult {
  keyring: Keyring;
  source: "env" | "file" | "generated";
  path?: string;
}

/**
 * Resolves the master key, in order:
 * 1. ARCANA_MASTER_KEY (base64)
 * 2. ARCANA_MASTER_KEY_FILE (e.g. a Docker secret)
 * 3. A key file in the data volume, generated on first start.
 *
 * Option 3 makes installation a single `docker compose up`, but the key then
 * lives on the same host as the database. It is still never written to the
 * database or to backups. Operators should copy it somewhere safe: losing it
 * makes every stored secret unrecoverable.
 */
export function resolveMasterKey(env: NodeJS.ProcessEnv = process.env): MasterKeyResult {
  const version = Number(env.ARCANA_MASTER_KEY_VERSION ?? "1");
  const ring = (raw: string): Keyring => ({ current: version, keys: new Map([[version, parseKey(raw)]]) });

  if (env.ARCANA_MASTER_KEY) return { keyring: ring(env.ARCANA_MASTER_KEY), source: "env" };
  if (env.ARCANA_MASTER_KEY_FILE) {
    return { keyring: ring(readFileSync(env.ARCANA_MASTER_KEY_FILE, "utf8")), source: "file", path: env.ARCANA_MASTER_KEY_FILE };
  }

  const path = env.ARCANA_GENERATED_KEY_PATH ?? "/data/keys/master.key";
  if (existsSync(path)) return { keyring: ring(readFileSync(path, "utf8")), source: "file", path };

  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, randomBytes(32).toString("base64") + "\n", { mode: 0o600, flag: "wx" });
  chmodSync(path, 0o600);
  return { keyring: ring(readFileSync(path, "utf8")), source: "generated", path };
}
