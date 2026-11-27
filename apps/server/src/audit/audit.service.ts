import { Inject, Injectable } from "@nestjs/common";
import { DB } from "../db/tokens";
import type { Database } from "../db/types";
import { auditLog } from "../db/schema";

export interface AuditEntry {
  actorId?: string | null;
  action: string;
  target?: string;
  ip?: string;
  details?: Record<string, unknown>;
}

/** Append-only. Never put secret values in `details`. */
@Injectable()
export class AuditService {
  constructor(@Inject(DB) private readonly db: Database) {}

  async record(e: AuditEntry, tx: Database = this.db): Promise<void> {
    await tx.insert(auditLog).values({
      actorId: e.actorId ?? null,
      action: e.action,
      target: e.target,
      ip: e.ip,
      details: e.details,
    });
  }
}
