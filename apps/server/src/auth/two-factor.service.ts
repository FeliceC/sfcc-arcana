import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { createHash, randomBytes } from "node:crypto";
import { and, count, eq, isNull, lt, or } from "drizzle-orm";
import { Secret, TOTP } from "otpauth";
import { DB } from "../db/tokens";
import { KEYRING } from "../crypto/tokens";
import type { Database } from "../db/types";
import type { Keyring } from "../crypto/secrets";
import { loginChallenges, recoveryCodes, secretBlobs, users } from "../db/schema";
import { readStoredSecret, replaceStoredSecret } from "../crypto/stored-secret";
import { AuditService } from "../audit/audit.service";
import { verifyPassword } from "./password";
import { accountAttempts } from "./account-attempts";

const ISSUER = "sfcc-arcana";
const RECOVERY_CODE_COUNT = 8;
const RECOVERY_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
const TOTP_CODE = /^\d{6}$/;
const totpAad = (userId: string) => `totp:${userId}`;
const hashRecoveryCode = (code: string) => createHash("sha256").update(code.toLowerCase().replace(/[^a-z2-7]/g, "")).digest("hex");

/** 10 characters (50 bits), shown as xxxxx-xxxxx. 32 letters, so every random byte maps without bias. */
function newRecoveryCode(): string {
  const characters = [...randomBytes(10)].map((byte) => RECOVERY_ALPHABET[byte & 31]).join("");
  return `${characters.slice(0, 5)}-${characters.slice(5)}`;
}

/** TOTP (RFC 6238: SHA-1, 6 digits, 30 seconds) as a second sign-in step for accounts with a local password. */
@Injectable()
export class TwoFactorService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(KEYRING) private readonly keyring: Keyring,
    private readonly audit: AuditService,
  ) {}

  /** What the account page needs: whether there is a password to change, and the state of two-factor. */
  async accountSecurity(userId: string) {
    const [user] = await this.db.select().from(users).where(eq(users.id, userId));
    if (!user) throw new NotFoundException("User not found");
    return {
      hasPassword: user.passwordHash !== null, sso: user.oidcSubject !== null,
      twoFactor: { enabled: user.totpEnabledAt !== null, recoveryCodesLeft: await this.unusedRecoveryCodes(userId) },
    };
  }

  /**
   * Starts enrolment with a new pending secret, given back once as an otpauth:// URI for the authenticator app.
   * Asks for the password, so a session left open cannot bind someone else's authenticator to the account.
   */
  async beginSetup(userId: string, password: string): Promise<{ secret: string; uri: string }> {
    const user = await this.localUser(userId);
    if (user.totpEnabledAt) throw new ConflictException("Two-factor authentication is already on");
    await this.checkProof(userId, "two_factor_on", () => verifyPassword(password, user.passwordHash!), "The password is not correct");
    const secret = new Secret({ size: 20 });
    const uri = new TOTP({ issuer: ISSUER, label: user.email, secret }).toString();
    await this.db.transaction(async (tx) => {
      const t = tx as unknown as Database;
      const secretId = await replaceStoredSecret(t, this.keyring, totpAad(userId), secret.base32, null);
      await t.update(users).set({ totpSecretId: secretId, totpLastCounter: null }).where(eq(users.id, userId));
      if (user.totpSecretId) await t.delete(secretBlobs).where(eq(secretBlobs.id, user.totpSecretId));
    });
    return { secret: secret.base32, uri };
  }

  /** Turns two-factor on once the app shows a valid code; returns the recovery codes, which are never shown again. */
  async confirmSetup(userId: string, code: string): Promise<string[]> {
    const user = await this.localUser(userId);
    if (user.totpEnabledAt) throw new ConflictException("Two-factor authentication is already on");
    if (!user.totpSecretId) throw new BadRequestException("Start the set-up first");
    if (!(await this.acceptTotp(userId, code.trim()))) throw new BadRequestException("The code is not correct");
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
    await this.db.transaction(async (tx) => {
      const t = tx as unknown as Database;
      await t.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
      await t.insert(recoveryCodes).values(codes.map((recoveryCode) => ({ userId, codeHash: hashRecoveryCode(recoveryCode) })));
      await t.update(users).set({ totpEnabledAt: new Date() }).where(eq(users.id, userId));
      await this.audit.record({ actorId: userId, action: "auth.totp_enabled" }, t);
    });
    return codes;
  }

  /** Turns two-factor off; needs the password and a code (or a recovery code), so a session left open is not enough. */
  async disable(userId: string, proof: { password: string; code: string }): Promise<void> {
    const user = await this.localUser(userId);
    if (!user.totpEnabledAt) throw new BadRequestException("Two-factor authentication is not on");
    await this.checkProof(userId, "two_factor_off",
      async () => (await verifyPassword(proof.password, user.passwordHash!)) && this.verifyCode(userId, proof.code),
      "The password or the code is not correct");
    await this.clear(userId);
    await this.audit.record({ actorId: userId, action: "auth.totp_disabled" });
  }

  /** For an admin, when someone lost their authenticator: they sign in with the password alone and can set it up again. */
  async reset(actorId: string, userId: string): Promise<void> {
    const [user] = await this.db.select({ totpSecretId: users.totpSecretId }).from(users).where(eq(users.id, userId));
    if (!user) throw new NotFoundException("User not found");
    if (!user.totpSecretId) throw new BadRequestException("Two-factor authentication is not on for this user");
    await this.clear(userId);
    await this.audit.record({ actorId, action: "auth.totp_reset", target: userId });
  }

  /** Accepts a current TOTP code or an unused recovery code; either works once only. */
  async verifyCode(userId: string, code: string): Promise<boolean> {
    const trimmed = code.trim();
    return TOTP_CODE.test(trimmed) ? this.acceptTotp(userId, trimmed) : this.acceptRecoveryCode(userId, trimmed);
  }

  /** Wrong answers count towards the account's attempt limit and are audited; a right one resets the count. */
  private async checkProof(userId: string, purpose: string, proofHolds: () => Promise<boolean>, wrongMessage: string): Promise<void> {
    accountAttempts.assertAllowed(userId);
    if (!(await proofHolds())) {
      accountAttempts.recordFailure(userId);
      await this.audit.record({ actorId: userId, action: "auth.account_check_failed", details: { purpose } });
      throw new BadRequestException(wrongMessage);
    }
    accountAttempts.clear(userId);
  }

  private async localUser(userId: string) {
    const [user] = await this.db.select().from(users).where(eq(users.id, userId));
    if (!user) throw new NotFoundException("User not found");
    if (!user.passwordHash) throw new BadRequestException("This account signs in with single sign-on: two-factor is up to the provider");
    return user;
  }

  /** Codes from the previous and next 30 s are accepted for clock drift, but never a step at or before the last one used. */
  private async acceptTotp(userId: string, code: string): Promise<boolean> {
    const [user] = await this.db.select({ totpSecretId: users.totpSecretId }).from(users).where(eq(users.id, userId));
    const secret = await readStoredSecret(this.db, this.keyring, totpAad(userId), user?.totpSecretId ?? null);
    if (!secret) return false;
    const timestamp = Date.now();
    const delta = TOTP.validate({ token: code, secret: Secret.fromBase32(secret), timestamp, window: 1 });
    if (delta === null) return false;
    const counter = TOTP.counter({ timestamp }) + delta;
    const accepted = await this.db.update(users).set({ totpLastCounter: counter })
      .where(and(eq(users.id, userId), or(isNull(users.totpLastCounter), lt(users.totpLastCounter, counter))))
      .returning({ id: users.id });
    return accepted.length > 0;
  }

  private async acceptRecoveryCode(userId: string, code: string): Promise<boolean> {
    const used = await this.db.update(recoveryCodes).set({ usedAt: new Date() })
      .where(and(eq(recoveryCodes.userId, userId), eq(recoveryCodes.codeHash, hashRecoveryCode(code)), isNull(recoveryCodes.usedAt)))
      .returning({ id: recoveryCodes.id });
    if (!used.length) return false;
    await this.audit.record({ actorId: userId, action: "auth.recovery_code_used", details: { left: await this.unusedRecoveryCodes(userId) } });
    return true;
  }

  private async unusedRecoveryCodes(userId: string): Promise<number> {
    const [unused] = await this.db.select({ n: count() }).from(recoveryCodes)
      .where(and(eq(recoveryCodes.userId, userId), isNull(recoveryCodes.usedAt)));
    return unused?.n ?? 0;
  }

  private async clear(userId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const t = tx as unknown as Database;
      const [user] = await t.select({ totpSecretId: users.totpSecretId }).from(users).where(eq(users.id, userId));
      await t.update(users).set({ totpSecretId: null, totpEnabledAt: null, totpLastCounter: null }).where(eq(users.id, userId));
      if (user?.totpSecretId) await t.delete(secretBlobs).where(eq(secretBlobs.id, user.totpSecretId));
      await t.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
      await t.delete(loginChallenges).where(eq(loginChallenges.userId, userId));
    });
  }
}