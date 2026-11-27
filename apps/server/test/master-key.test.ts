import { describe, it, expect } from "vitest";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveMasterKey } from "../src/config/master-key";

describe("resolveMasterKey", () => {
  it("generates a key on first start and reuses it afterwards", () => {
    const path = join(mkdtempSync(join(tmpdir(), "arcana-")), "keys", "master.key");
    const env = { ARCANA_GENERATED_KEY_PATH: path };
    const first = resolveMasterKey(env);
    expect(first.source).toBe("generated");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const second = resolveMasterKey(env);
    expect(second.source).toBe("file");
    expect(second.keyring.keys.get(1)).toEqual(first.keyring.keys.get(1));
    expect(Buffer.from(readFileSync(path, "utf8").trim(), "base64")).toHaveLength(32);
  });
  it("prefers an explicit key", () => {
    const key = Buffer.alloc(32, 7).toString("base64");
    expect(resolveMasterKey({ ARCANA_MASTER_KEY: key }).source).toBe("env");
  });
});
