import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { randomBytes } from "node:crypto";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { DB } from "../db/tokens";
import type { Database } from "../db/types";
import { apiTokens, users } from "../db/schema";
import { AuditService } from "../audit/audit.service";
import { sha256, type SessionUser } from "../auth/auth.service";

export type TokenLevel = "read" | "propose";
export const TOKEN_MAX_DAYS = 90;
/** Recognisable in logs and secret scanners. */
const TOKEN_PREFIX = "arc_";

@Injectable()
export class ApiTokensService {
  constructor(@Inject(DB) private readonly db: Database, private readonly audit: AuditService) {}

  /** The token is returned once and only its hash is kept. */
  async create(userId: string, input: { name: string; level: TokenLevel; days: number }) {
    if (!Number.isInteger(input.days) || input.days < 1 || input.days > TOKEN_MAX_DAYS) throw new BadRequestException(`A token lasts 1 to ${TOKEN_MAX_DAYS} days`);
    const token = TOKEN_PREFIX + randomBytes(32).toString("base64url");
    const [row] = await this.db.insert(apiTokens).values({
      userId, name: input.name.trim(), level: input.level, tokenHash: sha256(token), expiresAt: new Date(Date.now() + input.days * 86_400_000),
    }).returning();
    await this.audit.record({ actorId: userId, action: "token.created", target: row!.id, details: { name: row!.name, level: row!.level, expiresAt: row!.expiresAt.toISOString() } });
    return { token, ...this.view(row!) };
  }

  async list(userId: string) {
    const rows = await this.db.select().from(apiTokens).where(eq(apiTokens.userId, userId)).orderBy(desc(apiTokens.createdAt));
    return rows.map((r) => this.view(r));
  }

  async revoke(userId: string, id: string) {
    const [row] = await this.db.update(apiTokens).set({ revokedAt: new Date() })
      .where(and(eq(apiTokens.id, id), eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt))).returning();
    if (!row) throw new NotFoundException();
    await this.audit.record({ actorId: userId, action: "token.revoked", target: id, details: { name: row.name } });
  }

  /** The person and level behind a token, if it is valid, not revoked, not expired, and its owner is active. */
  async resolve(token: string): Promise<{ user: SessionUser; tokenId: string; tokenName: string; level: TokenLevel } | null> {
    if (!token.startsWith(TOKEN_PREFIX)) return null;
    const [row] = await this.db.select({ t: apiTokens, u: users }).from(apiTokens).innerJoin(users, eq(users.id, apiTokens.userId))
      .where(and(eq(apiTokens.tokenHash, sha256(token)), isNull(apiTokens.revokedAt), gt(apiTokens.expiresAt, new Date())));
    if (!row || row.u.disabled) return null;
    await this.db.update(apiTokens).set({ lastUsedAt: new Date() }).where(eq(apiTokens.id, row.t.id));
    return { user: { id: row.u.id, email: row.u.email, displayName: row.u.displayName }, tokenId: row.t.id, tokenName: row.t.name, level: row.t.level };
  }

  private view(r: typeof apiTokens.$inferSelect) {
    return { id: r.id, name: r.name, level: r.level, expiresAt: r.expiresAt, lastUsedAt: r.lastUsedAt, revokedAt: r.revokedAt, createdAt: r.createdAt };
  }
}
