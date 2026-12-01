-- Migration: design withdrawal markers on task_deliverables
-- Adds three nullable columns. Nothing existing is altered, dropped or backfilled; every current row keeps its values
-- (the new columns read as NULL, which means "not withdrawn").
-- Safe to run more than once (IF NOT EXISTS everywhere). Runs in one transaction.
--
-- Run it BEFORE starting a backend that contains this feature. sequelize.sync() creates missing tables on start, but it
-- never adds columns to an existing table, so without this file the backend fails with "column does not exist".
-- ADD COLUMN without a default is a catalogue change only; it takes a brief ACCESS EXCLUSIVE lock on task_deliverables.
--
-- Rollback: read DEVELOPMENT_ROADMAP.md first. Do not run it during recovery while withdrawal records exist: an older
-- backend would then treat withdrawn designs as ordinary required approvals again. The statement, for a deliberate
-- rollback only, is:
--   ALTER TABLE "task_deliverables" DROP COLUMN IF EXISTS "withdrawnVersionNumber",
--     DROP COLUMN IF EXISTS "withdrawnBy", DROP COLUMN IF EXISTS "withdrawnAt";

-- UP

BEGIN;

ALTER TABLE "task_deliverables"
  ADD COLUMN IF NOT EXISTS "withdrawnAt" TIMESTAMP WITH TIME ZONE NULL,
  ADD COLUMN IF NOT EXISTS "withdrawnBy" INTEGER NULL,
  ADD COLUMN IF NOT EXISTS "withdrawnVersionNumber" INTEGER NULL;

COMMIT;
