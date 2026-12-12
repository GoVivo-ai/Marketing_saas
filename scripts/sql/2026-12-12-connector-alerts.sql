-- Portal connector alerts: a Slack incoming webhook told when the connector
-- stops working (sign-in expired, portal page changed, offline) and when it
-- recovers. Additive and idempotent.
begin;

alter table "portal_connections" add column if not exists "alert_slack_webhook_url" text;
alter table "portal_connections" add column if not exists "alerted_state" text;

commit;
