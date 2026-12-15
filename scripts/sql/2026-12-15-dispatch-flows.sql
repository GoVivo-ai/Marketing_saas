-- Custom automations ("flows") for Dispatch: trigger + conditions + actions,
-- run by the messaging engine next to the built-in automations.
-- Additive and idempotent.
begin;

create table if not exists "dispatch_flows" (
  "id" text primary key,
  "workspace_id" text not null references "workspaces"("id") on delete cascade,
  "name" text not null,
  "mode" text not null default 'off',
  "trigger" jsonb not null,
  "conditions" jsonb not null default '{}'::jsonb,
  "actions" jsonb not null default '[]'::jsonb,
  "cooldown_minutes" integer not null default 60,
  "last_fired_at" timestamp,
  "fire_count" integer not null default 0,
  "created_by_id" text references "users"("id") on delete set null,
  "updated_by_id" text references "users"("id") on delete set null,
  "created_at" timestamp not null default now(),
  "updated_at" timestamp not null default now()
);
create index if not exists "dispatch_flow_ws_idx" on "dispatch_flows" ("workspace_id", "mode");

commit;
