-- Migration: records of design files removed under the retention policy
-- Creates one new table. Nothing existing is altered or dropped, and no data is changed.
-- Safe to run more than once (IF NOT EXISTS everywhere).
--
-- Run it BEFORE starting a backend that contains this feature. sequelize.sync() would also create the table on start;
-- running this first gives the same table with its column defaults.
--
-- No foreign keys: these are audit entries. Organization purge removes them (services/deletion.service.ts).
--
-- Rollback (only while no cleanup has ever deleted a file; afterwards the records explain why files are missing):
--   DROP TABLE IF EXISTS "design_file_expirations";

-- UP

BEGIN;

CREATE TABLE IF NOT EXISTS "design_file_expirations" (
  "id"             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "versionId"      UUID NOT NULL,
  "storageKind"    VARCHAR(16) NOT NULL,
  "storageKey"     VARCHAR(500) NOT NULL,
  "fileSize"       INTEGER,
  "reason"         VARCHAR(24) NOT NULL,
  "status"         VARCHAR(16) NOT NULL,
  "attempts"       INTEGER NOT NULL DEFAULT 0,
  "lastError"      TEXT,
  "expiredAt"      TIMESTAMP WITH TIME ZONE,
  "createdAt"      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  "updatedAt"      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "design_file_expirations_version_unique"
  ON "design_file_expirations" ("versionId");

CREATE INDEX IF NOT EXISTS "design_file_expirations_organization_id_index"
  ON "design_file_expirations" ("organizationId");

COMMIT;
