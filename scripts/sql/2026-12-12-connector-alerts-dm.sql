-- Portal connector alerts can also go to one person as a Slack direct
-- message from Vivo's bot. Additive and idempotent.
begin;

alter table "portal_connections" add column if not exists "alert_slack_user_id" text;
alter table "portal_connections" add column if not exists "alert_slack_label" text;

commit;
