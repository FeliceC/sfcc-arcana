CREATE TABLE "changeset_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"changeset_id" uuid NOT NULL,
	"site_id" uuid NOT NULL,
	"definition_id" uuid NOT NULL,
	"instance_type" "instance_type" NOT NULL,
	"locale" text DEFAULT '' NOT NULL,
	"value_plain" jsonb,
	"value_secret_id" uuid
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"user_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sessions_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "changeset_items" ADD CONSTRAINT "changeset_items_changeset_id_changesets_id_fk" FOREIGN KEY ("changeset_id") REFERENCES "public"."changesets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changeset_items" ADD CONSTRAINT "changeset_items_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changeset_items" ADD CONSTRAINT "changeset_items_definition_id_preference_definitions_id_fk" FOREIGN KEY ("definition_id") REFERENCES "public"."preference_definitions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changeset_items" ADD CONSTRAINT "changeset_items_value_secret_id_secret_blobs_id_fk" FOREIGN KEY ("value_secret_id") REFERENCES "public"."secret_blobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cs_items_key_uq" ON "changeset_items" USING btree ("changeset_id","site_id","definition_id","instance_type","locale");