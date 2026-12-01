import { describe, it, expect, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { Secret, TOTP } from "otpauth";
import { makeApp } from "./helpers";
import { AdminService } from "../src/admin/admin.service";
import { loginChallenges, secretBlobs, sessions, users } from "../src/db/schema";

const STEP_MS = 30_000;
const codeFor = (secret: string, offsetSteps = 0) =>
  TOTP.generate({ secret: Secret.fromBase32(secret), timestamp: Date.now() + offsetSteps * STEP_MS });

/** Mid-step, so a code made "now" and checked a few milliseconds later is in the same 30 s window. */
function freezeMidStep() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Math.floor(Date.now() / STEP_MS) * STEP_MS + STEP_MS / 2);
}

async function withUser() {
  const app = await makeApp();
  const user = await app.auth.setup("ada@example.com", "Ada", "first password long");
  return { app, user };
}

async function enrolled() {
  const { app, user } = await withUser();
  const { secret, uri } = await app.twoFactor.beginSetup(user.id, "first password long");
  const recoveryCodes = await app.twoFactor.confirmSetup(user.id, codeFor(secret));
  return { app, user, secret, uri, recoveryCodes };
}

type App = Awaited<ReturnType<typeof makeApp>>;
const adminOf = (app: App) => new AdminService(app.db, app.audit);
const actions = async (app: App) => (await adminOf(app).auditLog()).map((a) => a.action);

async function challengeFor(app: App): Promise<string> {
  const result = await app.auth.signIn("ada@example.com", "first password long");
  if (!("challenge" in result)) throw new Error("expected a challenge");
  return result.challenge;
}

afterEach(() => { vi.useRealTimers(); });

describe("change own password", () => {
  it("refuses a wrong current password", async () => {
    const { app, user } = await withUser();
    const { token } = await app.auth.login("ada@example.com", "first password long");
    await expect(app.auth.changePassword({ userId: user.id, currentToken: token, currentPassword: "wrong password!!", newPassword: "second password long" }))
      .rejects.toThrow(/current password is not correct/);
    expect((await app.auth.login("ada@example.com", "first password long")).user.id).toBe(user.id);
  });

  it("keeps the current session, ends the others, and is audited", async () => {
    const { app, user } = await withUser();
    const current = await app.auth.login("ada@example.com", "first password long");
    const other = await app.auth.login("ada@example.com", "first password long");
    await app.auth.changePassword({ userId: user.id, currentToken: current.token, currentPassword: "first password long", newPassword: "second password long" });
    expect((await app.auth.resolve(current.token))?.id).toBe(user.id);
    expect(await app.auth.resolve(other.token)).toBeNull();
    await expect(app.auth.login("ada@example.com", "first password long")).rejects.toThrow(/Invalid credentials/);
    expect((await app.auth.login("ada@example.com", "second password long")).user.id).toBe(user.id);
    expect(await actions(app)).toContain("auth.password_changed");
  });

  it("is refused for a single sign-on user without a password", async () => {
    const { app } = await withUser();
    const [sso] = await app.db.insert(users).values({ email: "sso@example.com", displayName: "Sso", oidcSubject: "sub-1" }).returning();
    const { token } = await app.auth.startSession(sso!.id, undefined, "oidc");
    await expect(app.auth.changePassword({ userId: sso!.id, currentToken: token, currentPassword: "anything at all", newPassword: "second password long" }))
      .rejects.toThrow(/single sign-on/);
    await expect(app.twoFactor.beginSetup(sso!.id, "anything at all")).rejects.toThrow(/single sign-on/);
    expect((await app.twoFactor.accountSecurity(sso!.id)).hasPassword).toBe(false);
  });
});

describe("two-factor authentication", () => {
  it("enrols with a confirmed code, stores the secret encrypted, and gives 8 recovery codes once", async () => {
    freezeMidStep();
    const { app, user } = await withUser();
    const { secret, uri } = await app.twoFactor.beginSetup(user.id, "first password long");
    expect(uri).toMatch(/^otpauth:\/\/totp\/.*secret=/);
    expect(uri).toContain("algorithm=SHA1");
    const wrongCode = codeFor(secret) === "000000" ? "111111" : "000000";
    await expect(app.twoFactor.confirmSetup(user.id, wrongCode)).rejects.toThrow(/not correct/);
    const recoveryCodes = await app.twoFactor.confirmSetup(user.id, codeFor(secret));
    expect(recoveryCodes).toHaveLength(8);
    expect(new Set(recoveryCodes).size).toBe(8);
    await expect(app.twoFactor.beginSetup(user.id, "first password long")).rejects.toThrow(/already on/);

    const [row] = await app.db.select().from(users).where(eq(users.id, user.id));
    const [blob] = await app.db.select().from(secretBlobs).where(eq(secretBlobs.id, row!.totpSecretId!));
    expect(JSON.stringify(row)).not.toContain(secret);
    expect(JSON.stringify(blob)).not.toContain(secret);
    expect(blob!.algo).toBe("aes-256-gcm");
    expect((await app.twoFactor.accountSecurity(user.id)).twoFactor).toEqual({ enabled: true, recoveryCodesLeft: 8 });
    expect(await actions(app)).toContain("auth.totp_enabled");
  });

  it("signs in in two steps: the password alone gives a challenge, not a session", async () => {
    freezeMidStep();
    const { app, user, secret } = await enrolled();
    await expect(app.auth.login("ada@example.com", "first password long")).rejects.toThrow(/two-factor code is required/);
    const first = await app.auth.signIn("ada@example.com", "first password long");
    expect(first).not.toHaveProperty("token");
    if (!("challenge" in first)) throw new Error("expected a challenge");
    expect(await app.db.select().from(sessions)).toHaveLength(0);

    vi.setSystemTime(Date.now() + STEP_MS);
    const { token } = await app.auth.completeSignIn({ challenge: first.challenge, code: codeFor(secret) });
    expect((await app.auth.resolve(token))?.id).toBe(user.id);
    await expect(app.auth.completeSignIn({ challenge: first.challenge, code: codeFor(secret, 1) })).rejects.toThrow(/expired/);
  });

  it("accepts the previous window's code but refuses the same code twice", async () => {
    freezeMidStep();
    const { app, secret } = await enrolled();
    vi.setSystemTime(Date.now() + 2 * STEP_MS);
    const previous = codeFor(secret, -1);
    // The enrolment code was from the step before "previous", so "previous" is still unused.
    await app.auth.completeSignIn({ challenge: await challengeFor(app), code: previous });
    await expect(app.auth.completeSignIn({ challenge: await challengeFor(app), code: previous })).rejects.toThrow(/Invalid code/);
    await app.auth.completeSignIn({ challenge: await challengeFor(app), code: codeFor(secret) });
  });

  it("voids a challenge after 5 wrong codes and caps wrong codes per user across challenges", async () => {
    freezeMidStep();
    const { app, secret } = await enrolled();
    const right = codeFor(secret);
    const wrong = right === "123456" ? "654321" : "123456";
    const first = await challengeFor(app);
    for (let attempt = 0; attempt < 5; attempt++) await expect(app.auth.completeSignIn({ challenge: first, code: wrong })).rejects.toThrow(/Invalid code/);
    await expect(app.auth.completeSignIn({ challenge: first, code: right })).rejects.toThrow(/expired/);

    const second = await challengeFor(app);
    for (let attempt = 0; attempt < 5; attempt++) await expect(app.auth.completeSignIn({ challenge: second, code: wrong })).rejects.toThrow(/Invalid code/);
    await expect(app.auth.completeSignIn({ challenge: await challengeFor(app), code: right })).rejects.toThrow(/Too many wrong codes/);
    expect((await app.db.select().from(loginChallenges)).length).toBeGreaterThan(0);
    expect(await actions(app)).toContain("auth.login_failed");
  });

  it("takes each recovery code once", async () => {
    const { app, user, recoveryCodes } = await enrolled();
    const { token } = await app.auth.completeSignIn({ challenge: await challengeFor(app), code: recoveryCodes[0]!.toUpperCase() });
    expect((await app.auth.resolve(token))?.id).toBe(user.id);
    await expect(app.auth.completeSignIn({ challenge: await challengeFor(app), code: recoveryCodes[0]! })).rejects.toThrow(/Invalid code/);
    expect((await app.twoFactor.accountSecurity(user.id)).twoFactor.recoveryCodesLeft).toBe(7);
    expect(await actions(app)).toContain("auth.recovery_code_used");
  });

  it("is turned off only with the password and a code", async () => {
    freezeMidStep();
    const { app, user, secret, recoveryCodes } = await enrolled();
    vi.setSystemTime(Date.now() + STEP_MS);
    await expect(app.twoFactor.disable(user.id, { password: "wrong password!!", code: codeFor(secret) })).rejects.toThrow(/not correct/);
    await expect(app.twoFactor.disable(user.id, { password: "first password long", code: "zzzzz-zzzzz" })).rejects.toThrow(/not correct/);
    await app.twoFactor.disable(user.id, { password: "first password long", code: recoveryCodes[1]! });
    expect(await app.twoFactor.accountSecurity(user.id)).toMatchObject({ twoFactor: { enabled: false, recoveryCodesLeft: 0 } });
    const [row] = await app.db.select().from(users).where(eq(users.id, user.id));
    expect(row!.totpSecretId).toBeNull();
    expect(await app.db.select().from(secretBlobs)).toHaveLength(0);
    expect((await app.auth.login("ada@example.com", "first password long")).user.id).toBe(user.id);
    expect(await actions(app)).toContain("auth.totp_disabled");
  });

  it("can be reset by an admin for someone who lost their phone", async () => {
    const { app, user } = await enrolled();
    const admin = adminOf(app);
    const { id: otherId } = await admin.createUser(user.id, "bob@example.com", "Bob", "bob password long", []);
    const { secret } = await app.twoFactor.beginSetup(otherId, "bob password long");
    freezeMidStep();
    await app.twoFactor.confirmSetup(otherId, codeFor(secret));
    expect((await admin.listUsers()).find((u) => u.id === otherId)?.twoFactor).toBe(true);
    await app.twoFactor.reset(user.id, otherId);
    expect((await admin.listUsers()).find((u) => u.id === otherId)?.twoFactor).toBe(false);
    expect((await app.auth.login("bob@example.com", "bob password long")).user.id).toBe(otherId);
    await expect(app.twoFactor.reset(user.id, otherId)).rejects.toThrow(/not on/);
    const reset = (await admin.auditLog()).find((a) => a.action === "auth.totp_reset");
    expect(reset?.target).toBe(otherId);
  });
});
describe("wrong answers on the account pages", () => {
  it("asks for the password before two-factor can be set up", async () => {
    const { app, user } = await withUser();
    await expect(app.twoFactor.beginSetup(user.id, "not my password")).rejects.toThrow(/password is not correct/);
    expect(await actions(app)).toContain("auth.account_check_failed");
  });

  it("stops after five wrong passwords, even when the sixth is right", async () => {
    const { app, user } = await withUser();
    const [session] = await app.db.select().from(sessions).where(eq(sessions.userId, user.id));
    const change = (currentPassword: string) => app.auth.changePassword({ userId: user.id, currentToken: session?.tokenHash ?? "token", currentPassword, newPassword: "second password long" });
    for (let attempt = 0; attempt < 5; attempt++) await expect(change("wrong password!!")).rejects.toThrow(/not correct/);
    await expect(change("first password long")).rejects.toThrow(/Too many wrong attempts/);
    await expect(app.twoFactor.beginSetup(user.id, "first password long")).rejects.toThrow(/Too many wrong attempts/);
  });

  it("limits wrong codes when turning two-factor off", async () => {
    const { app, user } = await enrolled();
    for (let attempt = 0; attempt < 5; attempt++) {
      await expect(app.twoFactor.disable(user.id, { password: "first password long", code: "000000" })).rejects.toThrow(/not correct/);
    }
    await expect(app.twoFactor.disable(user.id, { password: "first password long", code: "000000" })).rejects.toThrow(/Too many wrong attempts/);
  });
});
