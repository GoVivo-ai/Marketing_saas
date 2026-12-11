-- EverDriven portal data: the provider's drivers, standing routes, offers and
-- the day's runs, read by the portal connector (v2.1+). Additive and idempotent.
-- Riders' names, contacts and home addresses are never stored.
begin;

alter table "drivers" add column if not exists "portal_driver_code" text;
alter table "drivers" add column if not exists "plate" text;
alter table "drivers" add column if not exists "photo_url" text;
alter table "drivers" add column if not exists "eligible_districts" jsonb;
alter table "portal_connections" add column if not exists "datasets" jsonb default '{}'::jsonb not null;

CREATE TABLE IF NOT EXISTS "portal_drivers" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"portal_id" text NOT NULL,
	"code" text,
	"mdd" text,
	"first_name" text,
	"last_name" text,
	"eligible" boolean DEFAULT false NOT NULL,
	"districts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"vehicle" jsonb,
	"photo_url" text,
	"deleted" boolean DEFAULT false NOT NULL,
	"driver_id" text,
	"first_seen_at" timestamp DEFAULT now() NOT NULL,
	"last_seen_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "portal_routes" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"portal_key" text NOT NULL,
	"status" text NOT NULL,
	"route_name" text,
	"start_date" date,
	"end_date" date,
	"districts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"trip_types" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"pickup_am_pm" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"trip_days" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"driver_code" text,
	"driver_name" text,
	"driver_id" text,
	"substitutes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"schedules" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"requirements" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"equipment" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"offered_at" timestamp,
	"first_seen_at" timestamp DEFAULT now() NOT NULL,
	"last_seen_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "portal_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"run_date" date NOT NULL,
	"vehicle_run_id" integer NOT NULL,
	"route_name" text NOT NULL,
	"run_state" text,
	"miles" numeric(8, 1),
	"passengers" integer,
	"districts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"driver_code" text,
	"driver_name" text,
	"driver_id" text,
	"substitute" boolean DEFAULT false NOT NULL,
	"plate" text,
	"stops" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"riders" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"requirements" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"equipment" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"first_seen_at" timestamp DEFAULT now() NOT NULL,
	"last_seen_at" timestamp DEFAULT now() NOT NULL
);

DO $$ BEGIN ALTER TABLE "portal_drivers" ADD CONSTRAINT "portal_drivers_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "portal_drivers" ADD CONSTRAINT "portal_drivers_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."drivers"("id") ON DELETE set null ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "portal_routes" ADD CONSTRAINT "portal_routes_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "portal_routes" ADD CONSTRAINT "portal_routes_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."drivers"("id") ON DELETE set null ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "portal_runs" ADD CONSTRAINT "portal_runs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "portal_runs" ADD CONSTRAINT "portal_runs_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."drivers"("id") ON DELETE set null ON UPDATE no action; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "portal_driver_unique" ON "portal_drivers" USING btree ("workspace_id","portal_id");
CREATE INDEX IF NOT EXISTS "portal_driver_mdd_idx" ON "portal_drivers" USING btree ("workspace_id","mdd");
CREATE INDEX IF NOT EXISTS "portal_driver_code_idx" ON "portal_drivers" USING btree ("workspace_id","code");
CREATE UNIQUE INDEX IF NOT EXISTS "portal_route_unique" ON "portal_routes" USING btree ("workspace_id","portal_key");
CREATE INDEX IF NOT EXISTS "portal_route_status_idx" ON "portal_routes" USING btree ("workspace_id","status");
CREATE INDEX IF NOT EXISTS "portal_route_driver_idx" ON "portal_routes" USING btree ("driver_id");
CREATE UNIQUE INDEX IF NOT EXISTS "portal_run_unique" ON "portal_runs" USING btree ("workspace_id","run_date","vehicle_run_id");
CREATE INDEX IF NOT EXISTS "portal_run_route_idx" ON "portal_runs" USING btree ("workspace_id","run_date","route_name");
CREATE INDEX IF NOT EXISTS "portal_run_driver_idx" ON "portal_runs" USING btree ("driver_id","run_date");

commit;
