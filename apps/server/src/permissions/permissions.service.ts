import { Inject, Injectable } from "@nestjs/common";
import { eq } from "drizzle-orm";
import { DB } from "../db/tokens";
import type { Database, InstanceType, PermissionAction } from "../db/types";
import { grants, userRoles } from "../db/schema";

export interface Scope {
  siteId?: string;
  groupId?: string;
  instanceType?: InstanceType;
}

type Grant = typeof grants.$inferSelect;

/** A grant with null columns applies to any value of that column. `admin` implies everything. */
export function grantAllows(g: Grant, action: PermissionAction, scope: Scope): boolean {
  if (g.action !== action && g.action !== "admin") return false;
  if (g.siteId && g.siteId !== scope.siteId) return false;
  if (g.groupId && g.groupId !== scope.groupId) return false;
  if (g.instanceType && g.instanceType !== scope.instanceType) return false;
  return true;
}

@Injectable()
export class PermissionsService {
  constructor(@Inject(DB) private readonly db: Database) {}

  async grantsFor(userId: string): Promise<Grant[]> {
    const rows = await this.db
      .select({ g: grants })
      .from(userRoles)
      .innerJoin(grants, eq(grants.roleId, userRoles.roleId))
      .where(eq(userRoles.userId, userId));
    return rows.map((r) => r.g);
  }

  async can(userId: string, action: PermissionAction, scope: Scope = {}): Promise<boolean> {
    return (await this.grantsFor(userId)).some((g) => grantAllows(g, action, scope));
  }

  async canAll(userId: string, action: PermissionAction, scopes: Scope[]): Promise<boolean> {
    const gs = await this.grantsFor(userId);
    return scopes.every((s) => gs.some((g) => grantAllows(g, action, s)));
  }

  /** Any grant on the site (or on all sites) lets the user see its values; secrets stay hidden. */
  async canSeeSite(userId: string, siteId: string): Promise<boolean> {
    return (await this.grantsFor(userId)).some((g) => g.action === "admin" || !g.siteId || g.siteId === siteId);
  }
}
