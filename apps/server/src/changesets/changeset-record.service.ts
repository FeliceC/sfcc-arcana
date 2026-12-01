import { ConflictException, ForbiddenException, Inject, Injectable } from "@nestjs/common";
import { and, asc, eq, inArray } from "drizzle-orm";
import { DB } from "../db/tokens";
import type { Database } from "../db/types";
import { auditLog, changesets, users } from "../db/schema";
import { AuditService } from "../audit/audit.service";
import { ChangesetsService } from "./changesets.service";

/** The steps worth reading back on a changeset page; item edits are left out, the changes themselves show them. */
const MILESTONES = [
  "changeset.created", "changeset.submitted", "changeset.approved", "changeset.rejected", "changeset.suggested",
  "changeset.scheduled", "changeset.unscheduled", "changeset.waiting_for_release", "changeset.expiry_set",
  "changeset.published", "changeset.scheduled_published", "changeset.scheduled_failed", "changeset.pushed", "changeset.push_failed",
  "changeset.revert_created", "changeset.rolled_back", "changeset.expired", "restore.changeset_created",
];
const SHOWN_DETAILS = ["comment", "at", "releaseTag", "error"] as const;

/** A changeset as a document: its title and intent, and what happened to it. */
@Injectable()
export class ChangesetRecordService {
  constructor(@Inject(DB) private readonly db: Database, private readonly changesets: ChangesetsService, private readonly audit: AuditService) {}

  async setDetails(actorId: string, changesetId: string, details: { title: string; description: string | null }) {
    const changeset = await this.changesets.get(changesetId);
    if (changeset.authorId !== actorId) throw new ForbiddenException("Only the author can change the title and description");
    if (changeset.status === "published" || changeset.status === "rolled_back") throw new ConflictException("A published changeset is part of the history");
    const [updated] = await this.db.update(changesets).set(details).where(eq(changesets.id, changesetId)).returning();
    await this.audit.record({ actorId, action: "changeset.details_set", target: changesetId });
    return updated!;
  }

  /** Oldest first, with review comments; never values. */
  async activity(changesetId: string) {
    const rows = await this.db.select({ action: auditLog.action, createdAt: auditLog.createdAt, details: auditLog.details, actor: users.displayName })
      .from(auditLog).leftJoin(users, eq(users.id, auditLog.actorId))
      .where(and(eq(auditLog.target, changesetId), inArray(auditLog.action, MILESTONES))).orderBy(asc(auditLog.createdAt));
    return rows.map(({ details, ...row }) => {
      const recorded = (details ?? {}) as Record<string, unknown>;
      return { ...row, ...Object.fromEntries(SHOWN_DETAILS.filter((field) => recorded[field] != null).map((field) => [field, recorded[field]])) };
    });
  }
}
