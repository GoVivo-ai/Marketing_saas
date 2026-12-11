-- Dispatch messaging (2026-12-11): the line's log/outbox, per-workspace setup,
-- broadcasts, and two driver flags. Additive only; safe to re-run.
ALTER TABLE "drivers" ADD COLUMN IF NOT EXISTS "close_nudge" boolean DEFAULT false NOT NULL;
ALTER TABLE "drivers" ADD COLUMN IF NOT EXISTS "sms_opt_out" boolean DEFAULT false NOT NULL;
CREATE TABLE IF NOT EXISTS "dispatch_broadcasts" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"body_en" text,
	"body_es" text,
	"audience" jsonb NOT NULL,
	"attachment_name" text,
	"attachment_type" text,
	"attachment_data" text,
	"start_at" timestamp NOT NULL,
	"end_at" timestamp,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"recipients" integer,
	"started_at" timestamp,
	"finished_at" timestamp,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
CREATE TABLE IF NOT EXISTS "dispatch_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"direction" text NOT NULL,
	"channel" text DEFAULT 'sms' NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"driver_id" text,
	"phone" text,
	"line_phone" text,
	"body" text,
	"language" text,
	"intent" text,
	"dedup_key" text,
	"broadcast_id" text,
	"send_after" timestamp,
	"expires_at" timestamp,
	"sent_at" timestamp,
	"error" text,
	"rc_message_id" text,
	"created_by_id" text,
	"meta" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL
);
CREATE TABLE IF NOT EXISTS "dispatch_messaging" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"sender_user_id" text,
	"features" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"templates" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"inbound_cursor" timestamp,
	"call_cursor" timestamp,
	"tick_locked_until" timestamp,
	"last_tick_at" timestamp,
	"last_tick_error" text,
	"last_tick_summary" jsonb,
	"updated_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "dispatch_messaging_workspace_id_unique" UNIQUE("workspace_id")
);
DO $$ BEGIN ALTER TABLE "dispatch_broadcasts" ADD CONSTRAINT "dispatch_broadcasts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "dispatch_broadcasts" ADD CONSTRAINT "dispatch_broadcasts_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "dispatch_messages" ADD CONSTRAINT "dispatch_messages_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "dispatch_messages" ADD CONSTRAINT "dispatch_messages_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."drivers"("id") ON DELETE set null ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "dispatch_messages" ADD CONSTRAINT "dispatch_messages_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "dispatch_messaging" ADD CONSTRAINT "dispatch_messaging_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "dispatch_messaging" ADD CONSTRAINT "dispatch_messaging_sender_user_id_users_id_fk" FOREIGN KEY ("sender_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "dispatch_messaging" ADD CONSTRAINT "dispatch_messaging_updated_by_id_users_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS "dispatch_broadcast_workspace_idx" ON "dispatch_broadcasts" USING btree ("workspace_id","start_at");
CREATE UNIQUE INDEX IF NOT EXISTS "dispatch_message_dedup" ON "dispatch_messages" USING btree ("workspace_id","dedup_key");
CREATE INDEX IF NOT EXISTS "dispatch_message_created_idx" ON "dispatch_messages" USING btree ("workspace_id","created_at");
CREATE INDEX IF NOT EXISTS "dispatch_message_outbox_idx" ON "dispatch_messages" USING btree ("workspace_id","status","send_after");
CREATE INDEX IF NOT EXISTS "dispatch_message_driver_idx" ON "dispatch_messages" USING btree ("driver_id","created_at");
CREATE INDEX IF NOT EXISTS "dispatch_message_phone_idx" ON "dispatch_messages" USING btree ("workspace_id","phone","created_at");
CREATE INDEX IF NOT EXISTS "dispatch_message_rc_idx" ON "dispatch_messages" USING btree ("workspace_id","rc_message_id");
CREATE INDEX IF NOT EXISTS "dispatch_message_broadcast_idx" ON "dispatch_messages" USING btree ("broadcast_id","status");
