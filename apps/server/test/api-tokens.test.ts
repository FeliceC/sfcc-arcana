import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { makeApp } from "./helpers";
import { ApiTokensService } from "../src/tokens/api-tokens.service";
import { apiTokens, users } from "../src/db/schema";

describe("API tokens", () => {
  it("are shown once, stored as a hash, limited to 90 days, revocable, and die with their owner's account", async () => {
    const app = await makeApp();
    const admin = await app.auth.setup("root@example.com", "Root", "root password long");
    const svc = new ApiTokensService(app.db, app.audit);
    await expect(svc.create(admin.id, { name: "x", level: "read", days: 91 })).rejects.toThrow(/90/);

    const made = await svc.create(admin.id, { name: "Claude Code", level: "propose", days: 30 });
    expect(made.token).toMatch(/^arc_/);
    const [row] = await app.db.select().from(apiTokens);
    expect(JSON.stringify(row)).not.toContain(made.token);
    expect(JSON.stringify(await svc.list(admin.id))).not.toContain(made.token);

    expect(await svc.resolve(made.token)).toMatchObject({ user: { id: admin.id }, level: "propose", tokenName: "Claude Code" });
    expect(await svc.resolve("arc_wrong")).toBeNull();
    // A token is not a login session.
    expect(await app.auth.resolve(made.token)).toBeNull();

    await app.db.update(users).set({ disabled: true }).where(eq(users.id, admin.id));
    expect(await svc.resolve(made.token)).toBeNull();
    await app.db.update(users).set({ disabled: false }).where(eq(users.id, admin.id));

    await svc.revoke(admin.id, made.id);
    expect(await svc.resolve(made.token)).toBeNull();

    const old = await svc.create(admin.id, { name: "old", level: "read", days: 1 });
    await app.db.update(apiTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(apiTokens.id, old.id));
    expect(await svc.resolve(old.token)).toBeNull();
    await app.close();
  });
});
