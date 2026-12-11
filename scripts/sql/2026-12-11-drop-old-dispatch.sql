-- Drops the August dispatch module's tables once Dispatch v2 is live and its
-- data has been re-imported (scripts/import-dispatch-roster.ts). DESTRUCTIVE:
-- take a backup first; run only by Victor's order.
BEGIN;
DROP TABLE IF EXISTS dispatch_schedule_trips, dispatch_interactions, dispatch_covers, dispatch_connections, dispatch_drivers CASCADE;
COMMIT;
