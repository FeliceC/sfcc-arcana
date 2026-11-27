import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { makeApp } from "./helpers";
import { startFakeProvider } from "./fake-oidc";
import { OidcLoginError, OidcService } from "../src/auth/oidc.service";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { AdminService } from "../src/admin/admin.service";
import { grants, roles, secretBlobs, settings, userRoles, users } from "../src/db/schema";

const ENV_KEYS = ["ARCANA_OIDC_ISSUER", "ARCANA_OIDC_CLIENT_ID", "ARCANA_OIDC_CLIENT_SECRET", "ARCANA_PUBLIC_URL", "ARCANA_OIDC_LABEL"];

describe("OpenID Connect configured by environment variables", () => {
  let provider: Awaited<ReturnType<typeof startFakeProvider>>;
  beforeAll(async () => {
    provider = await startFakeProvider();
    Object.assign(process.env, {
      ARCANA_OIDC_ISSUER: provider.issuer, ARCANA_OIDC_CLIENT_ID: "arcana", ARCANA_OIDC_CLIENT_SECRET: "s3cret",
      ARCANA_PUBLIC_URL: "http://arcana.test", ARCANA_OIDC_LABEL: "Acme SSO",
    });
  });
  afterAll(() => {
    provider.close();
    for (const k of ENV_KEYS) delete process.env[k];
  });
  const signIn = (oidc: OidcService, claims: Record<string, unknown>) => provider.signIn(oidc, claims);

  it("creates a user with no permissions, links only verified emails, refuses disabled users and bad state", async () => {
    const app = await makeApp();
    const admin = await app.auth.setup("root@example.com", "Root", "root password long");
    const oidc = new OidcService(app.db, app.auth, app.audit, app.keyring);
    expect(await oidc.publicInfo()).toEqual({ label: "Acme SSO" });
    // Environment variables win: the admin page is read-only.
    expect((await oidc.settingsView()).managedByEnv).toBe(true);
    await expect(oidc.saveSettings(admin.id, { enabled: false, issuer: "", clientId: "", scopes: "", label: "", publicUrl: "", linkByEmail: true })).rejects.toThrow(/environment variables/);

    // New person: account created just in time, no roles.
    const first = await signIn(oidc, { sub: "u-1", email: "Ada@Example.com", email_verified: true, name: "Ada L" });
    expect(first.user).toMatchObject({ email: "ada@example.com", displayName: "Ada L" });
    expect(await app.perms.grantsFor(first.user.id)).toEqual([]);
    expect((await app.auth.resolve(first.token))?.id).toBe(first.user.id);
    // Same subject again: same user.
    expect((await signIn(oidc, { sub: "u-1", email: "ada@example.com", email_verified: true })).user.id).toBe(first.user.id);

    // Existing local account with the same email: not linked while the email is unverified…
    await expect(signIn(oidc, { sub: "u-2", email: "root@example.com", email_verified: false })).rejects.toMatchObject({ code: "email_taken" });
    // …linked when verified, and the local password keeps working (break-glass).
    expect((await signIn(oidc, { sub: "u-2", email: "root@example.com", email_verified: true })).user.id).toBe(admin.id);
    expect((await app.auth.login("root@example.com", "root password long")).user.id).toBe(admin.id);

    // No email at all: refused.
    await expect(signIn(oidc, { sub: "u-3" })).rejects.toBeInstanceOf(OidcLoginError);

    // Disabled users can't get in.
    await app.db.update((await import("../src/db/schema")).users).set({ disabled: true }).where((await import("drizzle-orm")).eq((await import("../src/db/schema")).users.id, first.user.id));
    await expect(signIn(oidc, { sub: "u-1", email: "ada@example.com", email_verified: true })).rejects.toMatchObject({ code: "disabled" });

    // State mismatch or wrong nonce: refused.
    const { pending } = await oidc.start();
    await expect(oidc.finish({ code: "good-code", state: "other" }, pending)).rejects.toMatchObject({ code: "failed" });

    // An OIDC-only account has no password, so local sign-in can't be used for it.
    await expect(app.auth.login("ada@example.com", "anything at all")).rejects.toThrow();
    await app.close();
  });
});

describe("OpenID Connect configured in the app", () => {
  it("gives and takes back roles from the provider's groups, never touching roles given by an admin", async () => {
    const provider = await startFakeProvider();
    const app = await makeApp();
    const root = await app.auth.setup("root@example.com", "Root", "root password long");
    const oidc = new OidcService(app.db, app.auth, app.audit, app.keyring);
    await oidc.saveSettings(root.id, { enabled: true, issuer: provider.issuer, clientId: "arcana", clientSecret: "s3cret", scopes: "openid email profile", label: "SSO", publicUrl: "http://arcana.test", linkByEmail: true });
    const [approvers, editors, readers, admins] = await app.db.insert(roles).values([{ name: "approvers" }, { name: "editors" }, { name: "readers" }, { name: "sso admins" }]).returning();
    await app.db.insert(grants).values({ roleId: admins!.id, action: "admin" });
    await expect(oidc.saveRoleMapping(root.id, { claim: "groups", mappings: [{ group: "x", roleId: randomUUID() }] })).rejects.toThrow(/does not exist/);
    await oidc.saveRoleMapping(root.id, { claim: "groups", mappings: [
      { group: "g-approvers", roleId: approvers!.id }, { group: "g-editors", roleId: editors!.id }, { group: "g-admins", roleId: admins!.id },
    ] });
    const held = async (userId: string) => (await app.db.select().from(userRoles).where(eq(userRoles.userId, userId))).map((r) => r.roleId).sort();
    const sorted = (ids: string[]) => [...ids].sort();
    const ada = { sub: "u-1", email: "ada@example.com", email_verified: true };

    const first = await provider.signIn(oidc, { ...ada, groups: ["g-approvers", "unrelated"] });
    const id = first.user.id;
    expect(await held(id)).toEqual([approvers!.id]);

    // An admin gives "readers" by hand; it survives every group change, and an edit of the user keeps each role's origin.
    await new AdminService(app.db, app.audit).updateUser(root.id, id, { roleIds: [approvers!.id, readers!.id] });
    await provider.signIn(oidc, { ...ada, groups: ["g-editors"] });
    expect(await held(id)).toEqual(sorted([editors!.id, readers!.id]));

    // No groups claim, or too many groups for the token: nothing changes.
    await provider.signIn(oidc, ada);
    await provider.signIn(oidc, { ...ada, _claim_names: { groups: "src1" } });
    expect(await held(id)).toEqual(sorted([editors!.id, readers!.id]));

    // The provider never removes the last active admin.
    await provider.signIn(oidc, { ...ada, groups: ["g-admins"] });
    await app.db.update(users).set({ disabled: true }).where(eq(users.id, root.id));
    await provider.signIn(oidc, { ...ada, groups: [] });
    expect(await held(id)).toContain(admins!.id);
    provider.close();
    await app.close();
  });

  it("updates a returning person's name, and their email only when verified and not used by another account", async () => {
    const provider = await startFakeProvider();
    const app = await makeApp();
    const admin = await app.auth.setup("root@example.com", "Root", "root password long");
    const oidc = new OidcService(app.db, app.auth, app.audit, app.keyring);
    await oidc.saveSettings(admin.id, { enabled: true, issuer: provider.issuer, clientId: "arcana", clientSecret: "s3cret", scopes: "openid email profile", label: "SSO", publicUrl: "http://arcana.test", linkByEmail: true });

    const first = await provider.signIn(oidc, { sub: "u-1", email: "ada@example.com", email_verified: true, name: "Ada L" });
    const again = await provider.signIn(oidc, { sub: "u-1", email: "ada.lovelace@example.com", email_verified: true, name: "Ada Lovelace" });
    expect(again.user).toMatchObject({ id: first.user.id, displayName: "Ada Lovelace", email: "ada.lovelace@example.com" });

    // Another account already has this email: the name follows, the email stays.
    const taken = await provider.signIn(oidc, { sub: "u-1", email: "root@example.com", email_verified: true, name: "Ada King" });
    expect(taken.user).toMatchObject({ displayName: "Ada King", email: "ada.lovelace@example.com" });
    // Not verified: the email stays.
    const unverified = await provider.signIn(oidc, { sub: "u-1", email: "other@example.com", email_verified: false });
    expect(unverified.user.email).toBe("ada.lovelace@example.com");
    expect(unverified.user.displayName).toBe("Ada King");
    provider.close();
    await app.close();
  });

  it("is set by an admin without a restart, keeps the client secret encrypted and never shows it again", async () => {
    const provider = await startFakeProvider();
    const app = await makeApp();
    const admin = await app.auth.setup("root@example.com", "Root", "root password long");
    const oidc = new OidcService(app.db, app.auth, app.audit, app.keyring);
    expect(await oidc.publicInfo()).toBeNull();
    expect(await oidc.settingsView()).toMatchObject({ managedByEnv: false, enabled: false, hasClientSecret: false });

    const form = { enabled: true, issuer: provider.issuer, clientId: "arcana", scopes: "openid email profile", label: "Acme SSO", publicUrl: "http://arcana.test/", linkByEmail: true };
    await expect(oidc.saveSettings(admin.id, { ...form, clientId: "" })).rejects.toThrow(/client ID/);
    await expect(oidc.saveSettings(admin.id, { ...form, issuer: "ftp://x" })).rejects.toThrow(/https/);

    const view = await oidc.saveSettings(admin.id, { ...form, clientSecret: "s3cret" });
    expect(view).toMatchObject({ enabled: true, hasClientSecret: true, publicUrl: "http://arcana.test", callbackUrl: "http://arcana.test/api/auth/oidc/callback" });
    expect(JSON.stringify(view)).not.toContain("s3cret");
    const [row] = await app.db.select().from(settings);
    expect(JSON.stringify(row!.value)).not.toContain("s3cret");
    expect(await app.db.select().from(secretBlobs)).toHaveLength(1);

    // Applied at once: the sign-in button appears and the flow works.
    expect(await oidc.publicInfo()).toEqual({ label: "Acme SSO" });
    const first = await provider.signIn(oidc, { sub: "u-1", email: "ada@example.com", email_verified: true });
    expect(first.user.email).toBe("ada@example.com");

    // Saving without a new secret keeps the stored one; a new secret replaces it.
    expect((await oidc.saveSettings(admin.id, { ...form, label: "Company SSO" })).hasClientSecret).toBe(true);
    await oidc.saveSettings(admin.id, { ...form, clientSecret: "rotated" });
    expect(await app.db.select().from(secretBlobs)).toHaveLength(1);

    // Turned off: no button, the flow refuses to start.
    await oidc.saveSettings(admin.id, { ...form, enabled: false });
    expect(await oidc.publicInfo()).toBeNull();
    await expect(oidc.start()).rejects.toThrow(/not configured/);

    expect(await oidc.testIssuer(provider.issuer)).toMatchObject({ ok: true, issuer: provider.issuer });
    expect(await oidc.testIssuer("http://127.0.0.1:1")).toMatchObject({ ok: false });
    provider.close();
    await app.close();
  });
});
