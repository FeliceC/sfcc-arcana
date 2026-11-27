import { describe, it, expect, beforeAll } from "vitest";
import { eq } from "drizzle-orm";
import { makeApp } from "./helpers";
import { auditLog, grants, preferenceDefinitions, roles, secretBlobs, sites, userRoles } from "../src/db/schema";

let app: Awaited<ReturnType<typeof makeApp>>;
let admin: string, editor: string, approver: string;
let site: string, threshold: string, apiKey: string;

beforeAll(async () => {
  app = await makeApp();
  await app.demo.seed();
  admin = (await app.auth.setup("admin@example.com", "Admin", "correct horse battery")).id;
  editor = (await app.auth.createUser(admin, "ed@example.com", "Editor", "editor password 1")).id;
  approver = (await app.auth.createUser(admin, "ap@example.com", "Approver", "approver password 1")).id;
  const [edRole] = await app.db.insert(roles).values({ name: "editor" }).returning();
  const [apRole] = await app.db.insert(roles).values({ name: "approver" }).returning();
  await app.db.insert(grants).values([
    { roleId: edRole!.id, action: "edit" },
    { roleId: apRole!.id, action: "approve", instanceType: "production" },
    { roleId: apRole!.id, action: "publish" },
  ]);
  await app.db.insert(userRoles).values([{ userId: editor, roleId: edRole!.id }, { userId: approver, roleId: apRole!.id }]);
  site = (await app.db.select().from(sites).where(eq(sites.sfccSiteId, "RefArch")))[0]!.id;
  threshold = (await app.db.select().from(preferenceDefinitions).where(eq(preferenceDefinitions.attributeId, "freeShippingThreshold")))[0]!.id;
  apiKey = (await app.db.select().from(preferenceDefinitions).where(eq(preferenceDefinitions.attributeId, "paymentGatewayApiKey")))[0]!.id;
});

describe("auth", () => {
  it("refuses a second setup", async () => {
    await expect(app.auth.setup("x@example.com", "X", "another password")).rejects.toThrow(/already/);
  });
  it("logs in, resolves and logs out a session", async () => {
    const { token } = await app.auth.login("ED@example.com", "editor password 1");
    expect((await app.auth.resolve(token))?.id).toBe(editor);
    await app.auth.logout(token);
    expect(await app.auth.resolve(token)).toBeNull();
  });
  it("rejects a wrong password and audits it", async () => {
    await expect(app.auth.login("ed@example.com", "nope")).rejects.toThrow();
    const rows = await app.db.select().from(auditLog).where(eq(auditLog.action, "auth.login_failed"));
    expect(rows.length).toBeGreaterThan(0);
  });
});

describe("changeset workflow", () => {
  it("development changes need no approval (demo policy)", async () => {
    const cs = await app.changesets.create(editor, "Lower threshold on dev");
    await app.changesets.setItem(editor, cs.id, { siteId: site, definitionId: threshold, instanceType: "development", value: 10 });
    expect((await app.changesets.submit(editor, cs.id)).status).toBe("approved");
    // editor has no publish permission
    await expect(app.changesets.publish(editor, cs.id)).rejects.toThrow(/Publish permission/);
    expect((await app.changesets.publish(approver, cs.id)).status).toBe("published");
    const cur = await app.values.current(site, "development");
    expect(cur.find((v) => v.attributeId === "freeShippingThreshold")?.value).toBe(10);
  });

  it("production needs an approver other than the author, and edits void approvals", async () => {
    const cs = await app.changesets.create(approver, "Prod threshold");
    // approver has no edit permission
    await expect(app.changesets.setItem(approver, cs.id, { siteId: site, definitionId: threshold, instanceType: "production", value: 50 }))
      .rejects.toThrow(/Only the author|edit permission/);

    const cs2 = await app.changesets.create(editor, "Prod threshold");
    await app.changesets.setItem(editor, cs2.id, { siteId: site, definitionId: threshold, instanceType: "production", value: 50 });
    expect((await app.changesets.submit(editor, cs2.id)).status).toBe("in_review");
    await expect(app.changesets.review(editor, cs2.id, "approved")).rejects.toThrow(/Approve permission|Self-approval/);
    expect((await app.changesets.review(approver, cs2.id, "approved")).status).toBe("approved");

    // editing after approval sends it back to draft; old approval no longer counts
    await app.changesets.setItem(editor, cs2.id, { siteId: site, definitionId: threshold, instanceType: "production", value: 55 });
    expect((await app.changesets.get(cs2.id)).status).toBe("draft");
    await app.changesets.submit(editor, cs2.id);
    expect((await app.changesets.get(cs2.id)).status).toBe("in_review");
    await app.changesets.review(approver, cs2.id, "approved");
    await app.changesets.publish(approver, cs2.id);

    const hist = await app.values.history(site, threshold, "production");
    expect(hist.map((h) => h.value)).toEqual([55]);
    expect(hist[0]?.author).toBe("Editor");
  });

  it("keeps every version in history", async () => {
    const cs = await app.changesets.create(editor, "Dev again");
    await app.changesets.setItem(editor, cs.id, { siteId: site, definitionId: threshold, instanceType: "development", value: 12 });
    await app.changesets.submit(editor, cs.id);
    await app.changesets.publish(approver, cs.id);
    const hist = await app.values.history(site, threshold, "development");
    expect(hist.map((h) => [h.version, h.value])).toEqual([[2, 12], [1, 10]]);
  });
});

describe("secrets", () => {
  let versionId: string;
  it("stores secrets encrypted and never returns them in listings", async () => {
    const cs = await app.changesets.create(editor, "API key");
    await app.changesets.setItem(editor, cs.id, { siteId: site, definitionId: apiKey, instanceType: "development", value: "sk_live_TOPSECRET" });
    await app.changesets.submit(editor, cs.id);
    await app.changesets.publish(approver, cs.id);
    const blobs = await app.db.select().from(secretBlobs);
    expect(JSON.stringify(blobs)).not.toContain("TOPSECRET");
    const cur = (await app.values.current(site, "development")).find((v) => v.attributeId === "paymentGatewayApiKey")!;
    expect(cur.value).toBeNull();
    expect(cur.secret).toBe(true);
    versionId = cur.versionId;
  });
  it("reveals only with reveal_secret and audits both outcomes", async () => {
    await expect(app.values.revealSecret(editor, versionId)).rejects.toThrow(/permission/);
    expect(await app.values.revealSecret(admin, versionId)).toBe("sk_live_TOPSECRET");
    const actions = (await app.db.select().from(auditLog)).map((a) => a.action);
    expect(actions).toContain("secret.reveal_denied");
    expect(actions).toContain("secret.revealed");
    expect(JSON.stringify(await app.db.select().from(auditLog))).not.toContain("TOPSECRET");
  });
});

describe("demo mode", () => {
  it("still allows creating the first admin after seeding the demo reviewer", async () => {
    const fresh = await (await import("./helpers")).makeApp();
    await fresh.demo.seed();
    expect(await fresh.auth.needsSetup()).toBe(true);
    await fresh.auth.setup("first@example.com", "First", "first admin password");
    expect(await fresh.auth.needsSetup()).toBe(false);
    const { user } = await fresh.auth.login("reviewer@demo.local", "demo-reviewer-pass");
    expect(await fresh.perms.can(user.id, "approve", { instanceType: "production" })).toBe(true);
    expect(await fresh.perms.can(user.id, "edit", { instanceType: "production" })).toBe(false);
  });
});
