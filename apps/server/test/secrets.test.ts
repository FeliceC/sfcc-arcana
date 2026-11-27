import { describe, it, expect } from "vitest";
import { randomBytes } from "node:crypto";
import { encryptSecret, decryptSecret, parseKey, type Keyring } from "../src/crypto/secrets";

const ring = (): Keyring => ({ current: 1, keys: new Map([[1, randomBytes(32)]]) });

describe("secrets", () => {
  it("round-trips and does not leak plaintext", () => {
    const k = ring();
    const blob = encryptSecret("s3cr3t-value", k, "pref:apiKey");
    expect(JSON.stringify(blob)).not.toContain("s3cr3t");
    expect(decryptSecret(blob, k, "pref:apiKey")).toBe("s3cr3t-value");
  });
  it("uses a fresh nonce each time", () => {
    const k = ring();
    expect(encryptSecret("x", k, "a").ciphertext).not.toBe(encryptSecret("x", k, "a").ciphertext);
  });
  it("rejects a blob moved to another context", () => {
    const k = ring();
    const blob = encryptSecret("v", k, "pref:a");
    expect(() => decryptSecret(blob, k, "pref:b")).toThrow();
  });
  it("rejects tampered ciphertext", () => {
    const k = ring();
    const blob = encryptSecret("value", k, "a");
    const bytes = Buffer.from(blob.ciphertext, "base64");
    bytes[0] = (bytes[0] ?? 0) ^ 1;
    expect(() => decryptSecret({ ...blob, ciphertext: bytes.toString("base64") }, k, "a")).toThrow();
  });
  it("rejects keys of the wrong size", () => {
    expect(() => parseKey(randomBytes(16).toString("base64"))).toThrow();
  });
});
