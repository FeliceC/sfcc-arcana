import { ConflictException, Inject, Injectable, UnauthorizedException } from "@nestjs/common";
import { createHash, randomBytes } from "node:crypto";
import { and, count, eq, gt } from "drizzle-orm";
import { DB } from "../db/tokens";
import type { Database } from "../db/types";
import { grants, roles, sessions, userRoles, users } from "../db/schema";
import { hashPassword, verifyPassword } from "./password";
import { AuditService } from "../audit/audit.service";

export interface SessionUser {
  id: string;
  email: string;
  displayName: string;
}

const SESSION_TTL_MS = Number(process.env.ARCANA_SESSION_HOURS ?? "12") * 3_600_000;
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

@Injectable()
export class AuthService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly audit: AuditService,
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

  async login(email: string, password: string, ip?: string): Promise<{ token: string; user: SessionUser }> {
    const [user] = await this.db.select().from(users).where(eq(users.email, email.toLowerCase()));
    const ok = user && !user.disabled && user.passwordHash ? await verifyPassword(password, user.passwordHash) : false;
    if (!user || !ok) {
      await this.audit.record({ action: "auth.login_failed", ip, details: { email: email.toLowerCase() } });
      throw new UnauthorizedException("Invalid credentials");
    }
    return this.startSession(user.id, ip, "password");
  }

  /** Opens a session for a user already authenticated (password or OIDC). */
  async startSession(userId: string, ip: string | undefined, method: "password" | "oidc"): Promise<{ token: string; user: SessionUser }> {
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
