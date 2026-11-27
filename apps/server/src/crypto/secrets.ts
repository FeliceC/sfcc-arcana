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

function keyFor(keyring: Keyring, version: number): Buffer {
  const key = keyring.keys.get(version);
  if (!key) throw new Error(`Key version ${version} not loaded`);
  return key;
}

/** Returns the ciphertext with the auth tag appended. */
function seal(key: Buffer, nonce: Buffer, plain: Buffer, aad: string): Buffer {
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG_LENGTH });
  cipher.setAAD(Buffer.from(aad, "utf8"));
  return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

function open(key: Buffer, nonce: Buffer, sealed: Buffer, aad: string): Buffer {
  const decipher = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG_LENGTH });
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(sealed.subarray(sealed.length - TAG_LENGTH));
  return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - TAG_LENGTH)), decipher.final()]);
}

/** `aad` binds the ciphertext to its context (e.g. preference id) so blobs cannot be swapped. */
export function encryptSecret(plain: string, keyring: Keyring, aad: string): SecretBlob {
  const nonce = randomBytes(12);
  return {
    algo: "aes-256-gcm",
    keyVersion: keyring.current,
    nonce: nonce.toString("base64"),
    ciphertext: seal(keyFor(keyring, keyring.current), nonce, Buffer.from(plain, "utf8"), aad).toString("base64"),
  };
}

export function decryptSecret(blob: SecretBlob, keyring: Keyring, aad: string): string {
  return open(keyFor(keyring, blob.keyVersion), Buffer.from(blob.nonce, "base64"), Buffer.from(blob.ciphertext, "base64"), aad).toString("utf8");
}

/** Encrypted backup file: magic · key version (uint32) · nonce · ciphertext with auth tag. */
const BACKUP_MAGIC = Buffer.from("ARCBAK01");
const BACKUP_AAD = "sfcc-arcana backup v1";

export function encryptBackup(plain: Buffer, keyring: Keyring): Buffer {
  const nonce = randomBytes(12);
  const version = Buffer.alloc(4);
  version.writeUInt32BE(keyring.current);
  return Buffer.concat([BACKUP_MAGIC, version, nonce, seal(keyFor(keyring, keyring.current), nonce, plain, BACKUP_AAD)]);
}

export function decryptBackup(data: Buffer, keyring: Keyring): Buffer {
  if (!data.subarray(0, BACKUP_MAGIC.length).equals(BACKUP_MAGIC)) throw new Error("Not an encrypted sfcc-arcana backup");
  const at = BACKUP_MAGIC.length;
  const key = keyFor(keyring, data.readUInt32BE(at));
  try {
    return open(key, data.subarray(at + 4, at + 16), data.subarray(at + 16), BACKUP_AAD);
  } catch {
    throw new Error("The backup can't be decrypted: wrong master key, or the file is damaged");
  }
}
