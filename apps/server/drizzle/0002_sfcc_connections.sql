ALTER TABLE "environments" ADD COLUMN "client_id" text;--> statement-breakpoint
ALTER TABLE "environments" ADD COLUMN "api_version" text DEFAULT 'v24_5' NOT NULL;--> statement-breakpoint
ALTER TABLE "environments" ADD COLUMN "last_test_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "environments" ADD COLUMN "last_test_ok" boolean;--> statement-breakpoint
ALTER TABLE "environments" ADD COLUMN "last_test_message" text;