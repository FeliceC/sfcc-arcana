import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { ChangesetsService } from "./changesets.service";
import { BackupService } from "../backup/backup.service";
import { LiveService } from "../live/live.service";

/** Checks every 30 seconds for scheduled changesets that are due. */
@Injectable()
export class SchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger("Scheduler");
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly changesets: ChangesetsService, private readonly backups: BackupService, private readonly live: LiveService) {}

  onModuleInit() {
    if (process.env.NODE_ENV === "test") return;
    this.timer = setInterval(() => void this.tick(), Number(process.env.ARCANA_SCHEDULER_MS ?? "30000"));
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const results = await this.changesets.runDue(new Date(), async (id, actor) => {
        await this.backups.create("pre_publish", actor);
      });
      if (results.length) this.live.changed(["changesets", "values"]);
      for (const r of results) {
        if (r.ok) this.log.log(`Scheduled changeset ${r.id} published`);
        else this.log.warn(`Scheduled changeset ${r.id} not published: ${r.error}`);
      }
    } catch (e) {
      this.log.error(`Scheduler run failed: ${e}`);
    } finally {
      this.running = false;
    }
  }
}
