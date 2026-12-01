import { BadRequestException, ConflictException, Inject, Injectable, UnauthorizedException } from "@nestjs/common";
import { createHash, randomBytes } from "node:crypto";
import { and, count, eq, gt, lt, ne, sql, sum } from "drizzle-orm";
import { DB } from "../db/tokens";
import type { Database } from "../db/types";
import { grants, loginChallenges, roles, sessions, userRoles, users } from "../db/schema";
import { hashPassword, verifyPassword } from "./password";
import { AuditService } from "../audit/audit.service";
import { TwoFactorService } from "./two-factor.service";
import { accountAttempts } from "./account-attempts";

export interface SessionUser {
  id: string;
  email: string;
  displayName: string;
}

export interface SessionStart {
  token: string;
  user: SessionUser;
}

const SESSION_TTL_MS = Number(process.env.ARCANA_SESSION_HOURS ?? "12") * 3_600_000;
const CHALLENGE_TTL_MS = 5 * 60_000;
const CODE_ATTEMPTS_PER_CHALLENGE = 5;
/** Over all of a user's open challenges, so asking for a new challenge does not buy more guesses. */
const CODE_ATTEMPTS_PER_USER = 10;
const CHALLENGE_EXPIRED = "This sign-in has expired: enter your password again";
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

@Injectable()
export class AuthService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly twoFactor: TwoFactorService,
  ) {}

  /** Setup is open until an admin exists (demo mode may already have created other users). */
  async needsSetup(db: Database = this.db): Promise<boolean> {
    const [row] = await db.select({ n: count() }).from(userRoles)
      .innerJoin(grants, eq(grants.roleId, userRoles.roleId))
      .where(eq(grants.action, "admin"));
    return (row?.n ?? 0) === 0;
  }

  /** Creates the first admin. Refused once any user exists. */
  async setup(email: string, displayName: string, password: string): Promise<SessionUser> {
    const passwordHash = await hashPassword(password);
    return this.db.transaction(async (tx) => {
      if (!(await this.needsSetup(tx as unknown as Database))) throw new ConflictException("Setup already completed");
      const [user] = await tx.insert(users).values({ email: email.toLowerCase(), displayName, passwordHash }).returning();
      const [role] = await tx.insert(roles).values({ name: "admin", description: "Full access" }).returning();
      await tx.insert(userRoles).values({ userId: user!.id, roleId: role!.id });
      await tx.insert(grants).values({ roleId: role!.id, action: "admin" });
      await this.audit.record({ actorId: user!.id, action: "setup.admin_created" }, tx as unknown as Database);
      return { id: user!.id, email: user!.email, displayName: user!.displayName };
    });
  }

  async createUser(actorId: string, email: string, displayName: string, password: string): Promise<SessionUser> {
    const passwordHash = await hashPassword(password);
    const [user] = await this.db.insert(users).values({ email: email.toLowerCase(), displayName, passwordHash }).returning();
    await this.audit.record({ actorId, action: "user.created", target: user!.id });
    return { id: user!.id, email: user!.email, displayName: user!.displayName };
  }

  /** Checks the password. With two-factor on, the answer is a challenge for the second step instead of a session. */
  async signIn(email: string, password: string, ip?: string): Promise<SessionStart | { challenge: string }> {
    const user = await this.checkPassword(email, password, ip);
    if (!user.totpEnabledAt) return this.startSession(user.id, ip, "password");
    return { challenge: await this.createChallenge(user.id) };
  }

  /** Password-only sign-in; refused for an account with two-factor on. */
  async login(email: string, password: string, ip?: string): Promise<SessionStart> {
    const user = await this.checkPassword(email, password, ip);
    if (user.totpEnabledAt) throw new UnauthorizedException("A two-factor code is required");
    return this.startSession(user.id, ip, "password");
  }

  /** Second step: the challenge from signIn and a TOTP or recovery code. */
  async completeSignIn(input: { challenge: string; code: string; ip?: string }): Promise<SessionStart> {
    const tokenHash = sha256(input.challenge);
    const [attempt] = await this.db.update(loginChallenges).set({ attempts: sql`${loginChallenges.attempts} + 1` })
      .where(and(eq(loginChallenges.tokenHash, tokenHash), gt(loginChallenges.expiresAt, new Date()), lt(loginChallenges.attempts, CODE_ATTEMPTS_PER_CHALLENGE)))
      .returning({ userId: loginChallenges.userId });
    if (!attempt) throw new UnauthorizedException(CHALLENGE_EXPIRED);
    const [spent] = await this.db.select({ attempts: sum(loginChallenges.attempts) }).from(loginChallenges)
      .where(and(eq(loginChallenges.userId, attempt.userId), gt(loginChallenges.expiresAt, new Date())));
    const withinLimit = Number(spent?.attempts ?? 0) <= CODE_ATTEMPTS_PER_USER;
    if (!withinLimit || !(await this.twoFactor.verifyCode(attempt.userId, input.code))) {
      const [user] = await this.db.select({ email: users.email }).from(users).where(eq(users.id, attempt.userId));
      await this.audit.record({ action: "auth.login_failed", ip: input.ip, details: { email: user?.email, reason: "two_factor" } });
      throw new UnauthorizedException(withinLimit ? "Invalid code" : "Too many wrong codes: wait a few minutes, then sign in again");
    }
    const consumed = await this.db.delete(loginChallenges).where(eq(loginChallenges.tokenHash, tokenHash)).returning({ id: loginChallenges.id });
    if (!consumed.length) throw new UnauthorizedException(CHALLENGE_EXPIRED);
    return this.startSession(attempt.userId, input.ip, "password");
  }

  /** Changes the signed-in user's own password and ends their other sessions; the current one stays. */
  async changePassword(input: { userId: string; currentToken: string; currentPassword: string; newPassword: string; ip?: string }): Promise<void> {
    const [user] = await this.db.select().from(users).where(eq(users.id, input.userId));
    if (!user?.passwordHash) throw new BadRequestException("This account signs in with single sign-on and has no password here");
    accountAttempts.assertAllowed(user.id);
    if (!(await verifyPassword(input.currentPassword, user.passwordHash))) {
      accountAttempts.recordFailure(user.id);
      await this.audit.record({ actorId: user.id, action: "auth.account_check_failed", ip: input.ip, details: { purpose: "password_change" } });
      throw new BadRequestException("The current password is not correct");
    }
    accountAttempts.clear(user.id);
    const passwordHash = await hashPassword(input.newPassword);
    await this.db.transaction(async (tx) => {
      const t = tx as unknown as Database;
      await t.update(users).set({ passwordHash }).where(eq(users.id, user.id));
      await t.delete(sessions).where(and(eq(sessions.userId, user.id), ne(sessions.tokenHash, sha256(input.currentToken))));
      await t.delete(loginChallenges).where(eq(loginChallenges.userId, user.id));
      await this.audit.record({ actorId: user.id, action: "auth.password_changed", ip: input.ip }, t);
    });
  }

  private async checkPassword(email: string, password: string, ip?: string) {
    const [user] = await this.db.select().from(users).where(eq(users.email, email.toLowerCase()));
    const ok = user && !user.disabled && user.passwordHash ? await verifyPassword(password, user.passwordHash) : false;
    if (!user || !ok) {
      await this.audit.record({ action: "auth.login_failed", ip, details: { email: email.toLowerCase() } });
      throw new UnauthorizedException("Invalid credentials");
    }
    return user;
  }

  private async createChallenge(userId: string): Promise<string> {
    await this.db.delete(loginChallenges).where(lt(loginChallenges.expiresAt, new Date()));
    const token = randomBytes(32).toString("base64url");
    await this.db.insert(loginChallenges).values({ tokenHash: sha256(token), userId, expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS) });
    return token;
  }

  /** Opens a session for a user already authenticated (password or OIDC). */
  async startSession(userId: string, ip: string | undefined, method: "password" | "oidc"): Promise<SessionStart> {
    const [user] = await this.db.select().from(users).where(eq(users.id, userId));
    if (!user || user.disabled) throw new UnauthorizedException("Invalid credentials");
    const token = randomBytes(32).toString("base64url");
    await this.db.insert(sessions).values({
      tokenHash: sha256(token),
      userId: user.id,
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    });
    await this.audit.record({ actorId: user.id, action: "auth.login", ip, details: method === "password" ? undefined : { method } });
    return { token, user: { id: user.id, email: user.email, displayName: user.displayName } };
  }

  async resolve(token: string): Promise<SessionUser | null> {
    const [row] = await this.db
      .select({ id: users.id, email: users.email, displayName: users.displayName, disabled: users.disabled })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.tokenHash, sha256(token)), gt(sessions.expiresAt, new Date())));
    if (!row || row.disabled) return null;
    return { id: row.id, email: row.email, displayName: row.displayName };
  }

  async logout(token: string): Promise<void> {
    await this.db.delete(sessions).where(eq(sessions.tokenHash, sha256(token)));
  }
}