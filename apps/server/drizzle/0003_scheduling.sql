ALTER TABLE "changesets" ADD COLUMN "scheduled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "changesets" ADD COLUMN "scheduled_by" uuid;--> statement-breakpoint
ALTER TABLE "changesets" ADD COLUMN "schedule_error" text;--> statement-breakpoint
ALTER TABLE "changesets" ADD CONSTRAINT "changesets_scheduled_by_users_id_fk" FOREIGN KEY ("scheduled_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;