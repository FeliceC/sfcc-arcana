CREATE TABLE "changeset_suggestions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"changeset_id" uuid NOT NULL,
	"site_id" uuid NOT NULL,
	"definition_id" uuid NOT NULL,
	"instance_type" "instance_type" NOT NULL,
	"locale" text DEFAULT '' NOT NULL,
	"comment" text NOT NULL,
	"value_plain" jsonb,
	"has_value" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"author_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "changeset_suggestions" ADD CONSTRAINT "changeset_suggestions_changeset_id_changesets_id_fk" FOREIGN KEY ("changeset_id") REFERENCES "public"."changesets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changeset_suggestions" ADD CONSTRAINT "changeset_suggestions_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changeset_suggestions" ADD CONSTRAINT "changeset_suggestions_definition_id_preference_definitions_id_fk" FOREIGN KEY ("definition_id") REFERENCES "public"."preference_definitions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changeset_suggestions" ADD CONSTRAINT "changeset_suggestions_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changeset_suggestions" ADD CONSTRAINT "changeset_suggestions_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "changeset_suggestions_changeset_idx" ON "changeset_suggestions" USING btree ("changeset_id");