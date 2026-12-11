-- Dispatch v2 (2026-12-11): new tables for the Dispatch module and its portal
-- connector. ADDITIVE ONLY — the August module's dispatch_* tables are left
-- untouched (see 2026-12-11-drop-old-dispatch.sql, run separately, later).
-- Run once against production, by Victor's order only (no migrations in this
-- repo; db:push is broken).
BEGIN;

CREATE TABLE "driver_covers" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"received_by" text,
	"received_by_id" text,
	"called_on" date NOT NULL,
	"affected_on" date NOT NULL,
	"company" text DEFAULT 'EverDriven' NOT NULL,
	"driver_id" text,
	"driver_name" text NOT NULL,
	"area" text,
	"reason" text,
	"runs" text,
	"rescue_driver_id" text,
	"rescue_driver_name" text,
	"rescue_mdd" text,
	"changed_in_portal_by" text,
	"payment" numeric(10, 2),
	"comments" text,
	"status" text DEFAULT 'open' NOT NULL,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
CREATE TABLE "driver_events" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"driver_id" text NOT NULL,
	"kind" text NOT NULL,
	"body" text,
	"occurred_at" timestamp DEFAULT now() NOT NULL,
	"author_id" text,
	"meta" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL
);
CREATE TABLE "drivers" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"lead_id" text,
	"mdd" text,
	"name" text NOT NULL,
	"norm_name" text NOT NULL,
	"phone" text,
	"phone_alt" text,
	"email" text,
	"state" text,
	"area" text,
	"address" text,
	"status" text DEFAULT 'active' NOT NULL,
	"has_routes" boolean DEFAULT true NOT NULL,
	"language" text,
	"eligibility" text DEFAULT 'unknown' NOT NULL,
	"eligibility_note" text,
	"eligibility_checked_at" timestamp,
	"vehicle" text,
	"emergency_name" text,
	"emergency_phone" text,
	"emergency_relation" text,
	"equipment" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"notes" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
CREATE TABLE "portal_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"provider" text DEFAULT 'everdriven' NOT NULL,
	"token_hash" text NOT NULL,
	"token_preview" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"interval_minutes" integer DEFAULT 10 NOT NULL,
	"window_start_hour" integer DEFAULT 5 NOT NULL,
	"window_end_hour" integer DEFAULT 19 NOT NULL,
	"timezone" text DEFAULT 'America/Los_Angeles' NOT NULL,
	"last_seen_at" timestamp,
	"agent_state" text,
	"agent_error" text,
	"agent_version" text,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
CREATE TABLE "portal_syncs" (
	"id" text PRIMARY KEY NOT NULL,
	"connection_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"trigger" text NOT NULL,
	"requested_by_id" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"requested_at" timestamp DEFAULT now() NOT NULL,
	"started_at" timestamp,
	"finished_at" timestamp,
	"result" jsonb,
	"error" text,
	"file_hash" text,
	"raw_csv" text
);
CREATE TABLE "trip_uploads" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"rows" integer NOT NULL,
	"upserted" integer NOT NULL,
	"status_changes" integer DEFAULT 0 NOT NULL,
	"unmatched" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
CREATE TABLE "trips" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"trip_date" date NOT NULL,
	"run" text NOT NULL,
	"start" text NOT NULL,
	"end" text,
	"driver_id" text,
	"driver_mdd" text,
	"driver_name" text,
	"vehicle" text,
	"stops" integer,
	"passengers" integer,
	"miles" numeric(8, 1),
	"status" text NOT NULL,
	"status_changed_at" timestamp DEFAULT now() NOT NULL,
	"first_seen_at" timestamp DEFAULT now() NOT NULL,
	"last_seen_at" timestamp DEFAULT now() NOT NULL
);
ALTER TABLE "driver_covers" ADD CONSTRAINT "driver_covers_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "driver_covers" ADD CONSTRAINT "driver_covers_received_by_id_users_id_fk" FOREIGN KEY ("received_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "driver_covers" ADD CONSTRAINT "driver_covers_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."drivers"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "driver_covers" ADD CONSTRAINT "driver_covers_rescue_driver_id_drivers_id_fk" FOREIGN KEY ("rescue_driver_id") REFERENCES "public"."drivers"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "driver_covers" ADD CONSTRAINT "driver_covers_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "driver_events" ADD CONSTRAINT "driver_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "driver_events" ADD CONSTRAINT "driver_events_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."drivers"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "driver_events" ADD CONSTRAINT "driver_events_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "drivers" ADD CONSTRAINT "drivers_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "drivers" ADD CONSTRAINT "drivers_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "portal_connections" ADD CONSTRAINT "portal_connections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "portal_connections" ADD CONSTRAINT "portal_connections_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "portal_syncs" ADD CONSTRAINT "portal_syncs_connection_id_portal_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."portal_connections"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "portal_syncs" ADD CONSTRAINT "portal_syncs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "portal_syncs" ADD CONSTRAINT "portal_syncs_requested_by_id_users_id_fk" FOREIGN KEY ("requested_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "trip_uploads" ADD CONSTRAINT "trip_uploads_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "trips" ADD CONSTRAINT "trips_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "trips" ADD CONSTRAINT "trips_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."drivers"("id") ON DELETE set null ON UPDATE no action;
CREATE INDEX "driver_cover_workspace_idx" ON "driver_covers" USING btree ("workspace_id","affected_on");
CREATE INDEX "driver_cover_driver_idx" ON "driver_covers" USING btree ("driver_id");
CREATE INDEX "driver_cover_rescue_idx" ON "driver_covers" USING btree ("rescue_driver_id");
CREATE INDEX "driver_event_driver_idx" ON "driver_events" USING btree ("driver_id","occurred_at");
CREATE INDEX "driver_event_workspace_idx" ON "driver_events" USING btree ("workspace_id","kind","occurred_at");
CREATE UNIQUE INDEX "driver_mdd_unique" ON "drivers" USING btree ("workspace_id","mdd");
CREATE INDEX "driver_workspace_idx" ON "drivers" USING btree ("workspace_id","status");
CREATE INDEX "driver_norm_name_idx" ON "drivers" USING btree ("workspace_id","norm_name");
CREATE INDEX "driver_lead_idx" ON "drivers" USING btree ("lead_id");
CREATE UNIQUE INDEX "portal_connection_unique" ON "portal_connections" USING btree ("workspace_id","provider");
CREATE UNIQUE INDEX "portal_connection_token_unique" ON "portal_connections" USING btree ("token_hash");
CREATE INDEX "portal_sync_connection_idx" ON "portal_syncs" USING btree ("connection_id","requested_at");
CREATE INDEX "portal_sync_status_idx" ON "portal_syncs" USING btree ("connection_id","status");
CREATE INDEX "trip_upload_workspace_idx" ON "trip_uploads" USING btree ("workspace_id","created_at");
CREATE UNIQUE INDEX "trip_unique" ON "trips" USING btree ("workspace_id","trip_date","run","start");
CREATE INDEX "trip_date_idx" ON "trips" USING btree ("workspace_id","trip_date");
CREATE INDEX "trip_driver_idx" ON "trips" USING btree ("driver_id","trip_date");

COMMIT;
