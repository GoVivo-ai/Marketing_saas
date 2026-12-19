-- Run view "show addresses & names": one run looked up live through the
-- connector. The answer is wiped once shown; the row is the record of who
-- looked at which run. Additive and idempotent.
begin;

create table if not exists "portal_lookups" (
  "id" text primary key,
  "workspace_id" text not null references "workspaces"("id") on delete cascade,
  "vehicle_run_id" integer not null,
  "requested_by" text references "users"("id") on delete set null,
  "status" text not null default 'pending',
  "result" jsonb,
  "error" text,
  "created_at" timestamp not null default now(),
  "picked_at" timestamp,
  "done_at" timestamp,
  "read_at" timestamp
);
create index if not exists "portal_lookup_ws_idx" on "portal_lookups" ("workspace_id", "status", "created_at");

commit;
