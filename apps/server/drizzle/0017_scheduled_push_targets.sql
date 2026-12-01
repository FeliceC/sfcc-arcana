ALTER TABLE "changesets" ADD COLUMN "push_environment_ids" uuid[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "changesets" ADD COLUMN "push_errors" jsonb;