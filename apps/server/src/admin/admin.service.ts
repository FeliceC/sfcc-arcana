import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, count, desc, eq, inArray, ne } from "drizzle-orm";
import { DB } from "../db/tokens";
import type { Database, InstanceType, PermissionAction } from "../db/types";
import {
  approvalPolicies, auditLog, changesets, environments, grants, preferenceDefinitions, preferenceValueVersions,
  roles, sessions, sites, snapshots, userRoles, users,
} from "../db/schema";
import { AuditService } from "../audit/audit.service";
import { hashPassword } from "../auth/password";

/** People who can still administer: an admin grant through any role, and not disabled. */
export async function countActiveAdmins(db: Database): Promise<number> {
  const [r] = await db.select({ n: count() }).from(userRoles)
    .innerJoin(grants, eq(grants.roleId, userRoles.roleId))
    .innerJoin(users, eq(users.id, userRoles.userId))
    .where(and(eq(grants.action, "admin"), eq(users.disabled, false)));
  return r?.n ?? 0;
}

export interface GrantInput {
  action: PermissionAction;
  siteId?: string | null;
  groupId?: string | null;
  instanceType?: InstanceType | null;
}

export interface PolicyInput {
  siteId?: string | null;
  groupId?: string | null;
  instanceType?: InstanceType | null;
  requiredApprovals: number;
  allowSelfApproval: boolean;
}

@Injectable()
export class AdminService {
  constructor(@Inject(DB) private readonly db: Database, private readonly audit: AuditService) {}

  // ---------- users ----------

  async listUsers() {
    const us = await this.db.select({
      id: users.id, email: users.email, displayName: users.displayName, disabled: users.disabled, createdAt: users.createdAt,
      oidcSubject: users.oidcSubject, passwordHash: users.passwordHash, totpEnabledAt: users.totpEnabledAt,
    }).from(users).orderBy(users.displayName);
    const links = await this.db.select().from(userRoles);
    return us.map(({ oidcSubject, passwordHash, totpEnabledAt, ...u }) => ({
      ...u, sso: oidcSubject !== null, hasPassword: passwordHash !== null, twoFactor: totpEnabledAt !== null,
      roleIds: links.filter((l) => l.userId === u.id).map((l) => l.roleId),
    }));
  }

  async createUser(actorId: string, email: string, displayName: string, password: string, roleIds: string[]) {
    const [exists] = await this.db.select({ id: users.id }).from(users).where(eq(users.email, email.toLowerCase()));
    if (exists) throw new ConflictException("A user with this email already exists");
    const passwordHash = await hashPassword(password);
    const [u] = await this.db.insert(users).values({ email: email.toLowerCase(), displayName, passwordHash }).returning();
    if (roleIds.length) await this.db.insert(userRoles).values(roleIds.map((roleId) => ({ userId: u!.id, roleId })));
    await this.audit.record({ actorId, action: "user.created", target: u!.id, details: { email: u!.email, roleIds } });
    return { id: u!.id };
  }

  async updateUser(actorId: string, id: string, patch: { displayName?: string; disabled?: boolean; roleIds?: string[]; password?: string }) {
    const [u] = await this.db.select().from(users).where(eq(users.id, id));
    if (!u) throw new NotFoundException("User not found");
    if (patch.disabled && id === actorId) throw new BadRequestException("You cannot disable your own account");

    await this.db.transaction(async (tx) => {
      const t = tx as unknown as Database;
      const set: Partial<typeof users.$inferInsert> = {};
      if (patch.displayName !== undefined) set.displayName = patch.displayName;
      if (patch.disabled !== undefined) set.disabled = patch.disabled;
      if (patch.password) set.passwordHash = await hashPassword(patch.password);
      if (Object.keys(set).length) await t.update(users).set(set).where(eq(users.id, id));
      if (patch.disabled || patch.password) await t.delete(sessions).where(eq(sessions.userId, id));
      if (patch.roleIds) {
        // Roles kept in the list keep their origin (given by an admin, or from the provider's groups).
        const held = (await t.select().from(userRoles).where(eq(userRoles.userId, id))).map((r) => r.roleId);
        const removed = held.filter((roleId) => !patch.roleIds!.includes(roleId));
        const added = patch.roleIds.filter((roleId) => !held.includes(roleId));
        if (removed.length) await t.delete(userRoles).where(and(eq(userRoles.userId, id), inArray(userRoles.roleId, removed)));
        if (added.length) await t.insert(userRoles).values(added.map((roleId) => ({ userId: id, roleId })));
      }
      if (await countActiveAdmins(t) === 0) throw new BadRequestException("At least one active admin must remain");
    });
    await this.audit.record({
      actorId, action: "user.updated", target: id,
      details: { displayName: patch.displayName, disabled: patch.disabled, roleIds: patch.roleIds, passwordReset: !!patch.password },
    });
  }

  // ---------- roles & grants ----------

  async listRoles() {
    const rs = await this.db.select().from(roles).orderBy(roles.name);
    const gs = await this.db.select().from(grants);
    const members = await this.db.select().from(userRoles);
    return rs.map((r) => ({
      ...r,
      grants: gs.filter((g) => g.roleId === r.id).map(({ id, action, siteId, groupId, instanceType }) => ({ id, action, siteId, groupId, instanceType })),
      memberCount: members.filter((m) => m.roleId === r.id).length,
    }));
  }

  async createRole(actorId: string, name: string, description: string | undefined, gs: GrantInput[]) {
    const [dup] = await this.db.select({ id: roles.id }).from(roles).where(eq(roles.name, name));
    if (dup) throw new ConflictException("A role with this name already exists");
    const [r] = await this.db.insert(roles).values({ name, description }).returning();
    if (gs.length) await this.db.insert(grants).values(gs.map((g) => ({ ...norm(g), roleId: r!.id })));
    await this.audit.record({ actorId, action: "role.created", target: r!.id, details: { name, grants: gs } });
    return { id: r!.id };
  }

  async updateRole(actorId: string, id: string, patch: { name?: string; description?: string; grants?: GrantInput[] }) {
    const [r] = await this.db.select().from(roles).where(eq(roles.id, id));
    if (!r) throw new NotFoundException("Role not found");
    if (patch.name && patch.name !== r.name) {
      const [dup] = await this.db.select({ id: roles.id }).from(roles).where(and(eq(roles.name, patch.name), ne(roles.id, id)));
      if (dup) throw new ConflictException("A role with this name already exists");
    }
    await this.db.transaction(async (tx) => {
      const t = tx as unknown as Database;
      if (patch.name !== undefined || patch.description !== undefined) {
        await t.update(roles).set({ name: patch.name ?? r.name, description: patch.description ?? r.description }).where(eq(roles.id, id));
      }
      if (patch.grants) {
        await t.delete(grants).where(eq(grants.roleId, id));
        if (patch.grants.length) await t.insert(grants).values(patch.grants.map((g) => ({ ...norm(g), roleId: id })));
      }
      if (await countActiveAdmins(t) === 0) throw new BadRequestException("At least one active admin must remain");
    });
    await this.audit.record({ actorId, action: "role.updated", target: id, details: patch as Record<string, unknown> });
  }

  async deleteRole(actorId: string, id: string) {
    await this.db.transaction(async (tx) => {
      const t = tx as unknown as Database;
      await t.delete(userRoles).where(eq(userRoles.roleId, id));
      await t.delete(grants).where(eq(grants.roleId, id));
      await t.delete(roles).where(eq(roles.id, id));
      if (await countActiveAdmins(t) === 0) throw new BadRequestException("At least one active admin must remain");
    });
    await this.audit.record({ actorId, action: "role.deleted", target: id });
  }

  // ---------- approval policies ----------

  async replacePolicies(actorId: string, ps: PolicyInput[]) {
    for (const p of ps) {
      if (!Number.isInteger(p.requiredApprovals) || p.requiredApprovals < 0 || p.requiredApprovals > 10) {
        throw new BadRequestException("Required approvals must be between 0 and 10");
      }
    }
    await this.db.transaction(async (tx) => {
      const t = tx as unknown as Database;
      await t.delete(approvalPolicies);
      if (ps.length) {
        await t.insert(approvalPolicies).values(ps.map((p) => ({
          siteId: p.siteId ?? null, groupId: p.groupId ?? null, instanceType: p.instanceType ?? null,
          requiredApprovals: p.requiredApprovals, allowSelfApproval: p.allowSelfApproval,
        })));
      }
    });
    await this.audit.record({ actorId, action: "policies.replaced", details: { policies: ps } });
  }

  // ---------- audit ----------

  async auditLog(limit = 200) {
    const rows = await this.db.select({ a: auditLog, actor: users.displayName })
      .from(auditLog).leftJoin(users, eq(users.id, auditLog.actorId))
      .orderBy(desc(auditLog.createdAt)).limit(limit);
    const labels = await this.auditTargetLabels(rows.map((r) => r.a));
    return rows.map(({ a, actor }) => ({ ...a, actor, targetLabel: a.target ? labels.get(a.target) ?? null : null }));
  }

  /** Human names for audit targets (changeset title, user, role, connection, preference), so the log
   * reads as sentences. Ids that no longer resolve (a deleted role) keep a null label. */
  private async auditTargetLabels(entries: { action: string; target: string | null; details: unknown }[]) {
    const ids = (prefix: string) => [...new Set(entries.filter((e) => e.target && e.action.startsWith(prefix)).map((e) => e.target!))];
    const labels = new Map<string, string>();
    const uuidRe = /^[0-9a-f-]{36}$/i;
    const valid = (xs: string[]) => xs.filter((x) => uuidRe.test(x));
    const cs = valid(ids("changeset."));
    if (cs.length) for (const r of await this.db.select({ id: changesets.id, l: changesets.title }).from(changesets).where(inArray(changesets.id, cs))) labels.set(r.id, r.l);
    const us = valid([...ids("user."), ...ids("setup."), ...ids("auth.totp_reset")]);
    if (us.length) for (const r of await this.db.select({ id: users.id, l: users.displayName }).from(users).where(inArray(users.id, us))) labels.set(r.id, r.l);
    const rs = valid(ids("role."));
    if (rs.length) for (const r of await this.db.select({ id: roles.id, l: roles.name }).from(roles).where(inArray(roles.id, rs))) labels.set(r.id, r.l);
    const es = valid(ids("environment."));
    if (es.length) for (const r of await this.db.select({ id: environments.id, l: environments.name }).from(environments).where(inArray(environments.id, es))) labels.set(r.id, r.l);
    const vs = valid(ids("secret."));
    if (vs.length) {
      const rows = await this.db.select({ id: preferenceValueVersions.id, attr: preferenceDefinitions.attributeId, site: sites.name, inst: preferenceValueVersions.instanceType })
        .from(preferenceValueVersions)
        .innerJoin(preferenceDefinitions, eq(preferenceDefinitions.id, preferenceValueVersions.definitionId))
        .innerJoin(sites, eq(sites.id, preferenceValueVersions.siteId))
        .where(inArray(preferenceValueVersions.id, vs));
      for (const r of rows) labels.set(r.id, `${r.attr} · ${r.site} · ${r.inst}`);
    }
    const ss = valid(ids("site."));
    if (ss.length) for (const r of await this.db.select({ id: sites.id, l: sites.name }).from(sites).where(inArray(sites.id, ss))) labels.set(r.id, r.l);
    const bs = valid(ids("backup."));
    if (bs.length) for (const r of await this.db.select({ id: snapshots.id, l: snapshots.trigger }).from(snapshots).where(inArray(snapshots.id, bs))) labels.set(r.id, r.l);
    return labels;
  }

  async rolesExist(ids: string[]) {
    if (!ids.length) return;
    const found = await this.db.select({ id: roles.id }).from(roles).where(inArray(roles.id, ids));
    if (found.length !== new Set(ids).size) throw new BadRequestException("Unknown role");
  }
}

function norm(g: GrantInput) {
  return { action: g.action, siteId: g.siteId ?? null, groupId: g.groupId ?? null, instanceType: g.instanceType ?? null };
}