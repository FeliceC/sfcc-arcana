import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { ChangesetsService } from "./changesets.service";
import { BackupService } from "../backup/backup.service";
import { LiveService } from "../live/live.service";
import { DriftService } from "../drift/drift.service";
import { SfccPublishService } from "../publish/sfcc-publish.service";
import { RestoreService } from "../restore/restore.service";

/** Checks every 30 seconds for scheduled changesets, expired ones and a scheduled drift check that are due. */
@Injectable()
export class SchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger("Scheduler");
  private timer?: NodeJS.Timeout;
  private running = false;
  private driftRunning = false;

  constructor(
    private readonly changesets: ChangesetsService, private readonly backups: BackupService, private readonly live: LiveService,
    private readonly drift: DriftService, private readonly sfccPublish: SfccPublishService, private readonly restore: RestoreService,
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === "test") return;
    this.timer = setInterval(() => void this.tick(), Number(process.env.ARCANA_SCHEDULER_MS ?? "30000"));
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick() {
    // Reading SFCC can take minutes: it must not hold back scheduled publications.
    void this.runScheduledDrift();
    if (this.running) return;
    this.running = true;
    try {
      const results = await this.changesets.runDue(new Date(), async (id, actor) => {
        await this.backups.create("pre_publish", actor);
      }, (id, actor, environmentIds) => this.sfccPublish.pushToEach(actor, id, environmentIds));
      if (results.length) this.live.changed(["changesets", "values"]);
      for (const r of results) {
        for (let failure of (r.pushes ?? []).filter((push) => !push.ok)) {
          this.log.warn(`Scheduled changeset ${r.id} not sent to ${failure.environment}: ${failure.error}`);
        }
        if (r.ok) this.log.log(`Scheduled changeset ${r.id} published`);
        else this.log.warn(`Scheduled changeset ${r.id} not published: ${r.error}`);
      }
    } catch (e) {
      this.log.error(`Scheduler run failed: ${e}`);
    }
    try {
      const expired = await this.restore.revertExpired(new Date());
      if (expired.length) this.live.changed(["changesets"]);
      for (let run of expired) {
        if (run.revertChangesetId) this.log.log(`Changeset ${run.id} expired: revert draft ${run.revertChangesetId} created`);
        else this.log.warn(`Changeset ${run.id} expired, no revert draft: ${run.error}`);
      }
    } catch (e) {
      this.log.error(`Expiry run failed: ${e}`);
    } finally {
      this.running = false;
    }
  }

  async runScheduledDrift(now = new Date()) {
    if (this.driftRunning) return;
    this.driftRunning = true;
    try {
      const results = await this.drift.runScheduled(now);
      for (const r of results ?? []) {
        if (r.error) this.log.warn(`Scheduled drift check of ${r.environmentId} failed: ${r.error}`);
        else if (r.failedReads) this.log.warn(`Scheduled drift check of ${r.environmentId}: ${r.differences} differences, ${r.failedReads} groups not readable`);
        else this.log.log(`Scheduled drift check of ${r.environmentId}: ${r.differences} differences`);
      }
    } catch (e) {
      this.log.error(`Scheduled drift check failed: ${e}`);
    } finally {
      this.driftRunning = false;
    }
  }
}
