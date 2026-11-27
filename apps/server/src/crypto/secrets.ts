import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

/**
 * Application-level encryption for secret values (password-type preferences,
 * SFCC API credentials).
 *
 * - AES-256-GCM, random 96-bit nonce per value, authenticated.
 * - The master key never lives in the database or in backups: it is read from
 *   ARCANA_MASTER_KEY_FILE (Docker secret) or ARCANA_MASTER_KEY.
 * - Every blob records the key version, so keys can be rotated by re-encrypting.
 *
 * Limit: the running server must hold the key to push values to SFCC, so an
 * attacker with control of the running process can read secrets. Encryption
 * protects stolen databases and backups, not a compromised host.
 */

export interface SecretBlob {
  algo: "aes-256-gcm";
  keyVersion: number;
  nonce: string; // base64
  ciphertext: string; // base64, auth tag appended
}

export interface Keyring {
  current: number;
  keys: Map<number, Buffer>;
}

const TAG_LENGTH = 16;

export function parseKey(raw: string): Buffer {
  const key = Buffer.from(raw.trim(), "base64");
  if (key.length !== 32) {
    throw new Error("Master key must be 32 bytes encoded as base64 (openssl rand -base64 32)");
  }
  return key;
}

export function loadKeyringFromEnv(env: NodeJS.ProcessEnv = process.env): Keyring {
  const raw = env.ARCANA_MASTER_KEY_FILE
    ? readFileSync(env.ARCANA_MASTER_KEY_FILE, "utf8")
    : env.ARCANA_MASTER_KEY;
  if (!raw) throw new Error("Missing ARCANA_MASTER_KEY_FILE or ARCANA_MASTER_KEY");
  const version = Number(env.ARCANA_MASTER_KEY_VERSION ?? "1");
  return { current: version, keys: new Map([[version, parseKey(raw)]]) };
}

/** `aad` binds the ciphertext to its context (e.g. preference id) so blobs cannot be swapped. */
export function encryptSecret(plain: string, keyring: Keyring, aad: string): SecretBlob {
  const key = keyring.keys.get(keyring.current);
  if (!key) throw new Error(`Key version ${keyring.current} not loaded`);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG_LENGTH });
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return {
    algo: "aes-256-gcm",
    keyVersion: keyring.current,
    nonce: nonce.toString("base64"),
    ciphertext: body.toString("base64"),
  };
}

export function decryptSecret(blob: SecretBlob, keyring: Keyring, aad: string): string {
  const key = keyring.keys.get(blob.keyVersion);
  if (!key) throw new Error(`Key version ${blob.keyVersion} not loaded`);
  const data = Buffer.from(blob.ciphertext, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(blob.nonce, "base64"), {
    authTagLength: TAG_LENGTH,
  });
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(data.subarray(data.length - TAG_LENGTH));
  return Buffer.concat([decipher.update(data.subarray(0, data.length - TAG_LENGTH)), decipher.final()]).toString("utf8");
}
