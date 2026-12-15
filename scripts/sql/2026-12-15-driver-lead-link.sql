-- Driver ↔ lead link (2026-12-15): records how each driver's lead_id was set,
-- so the automatic matcher never overrides a person's choice. ADDITIVE ONLY.
-- Run once per database, by Victor's order only (no migrations in this repo).
BEGIN;

ALTER TABLE "drivers" ADD COLUMN IF NOT EXISTS "lead_link_via" text;
ALTER TABLE "drivers" ADD COLUMN IF NOT EXISTS "lead_linked_at" timestamp;

-- Links made by the roster import (matched by phone) predate the column.
UPDATE "drivers" SET "lead_link_via" = 'import', "lead_linked_at" = "created_at"
WHERE "lead_id" IS NOT NULL AND "lead_link_via" IS NULL;

COMMIT;
