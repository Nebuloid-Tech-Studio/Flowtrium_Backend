-- Migration: organization upgrade requests (WorkZen), Step 7
-- UNTESTED and NOT EXECUTED. Review, take a database backup, then apply by hand with ON_ERROR_STOP:
--   psql -h localhost -U postgres -d flowtrium -v ON_ERROR_STOP=1 -f migrations/add-organization-upgrade-requests.sql
-- Do NOT run it inside an outer transaction (psql -1); this file opens its own.
--
-- Creates one new table, its indexes, and a foreign key to organization_settings(id) with ON DELETE RESTRICT.
-- Nothing existing is altered, dropped or deleted. Signup access requests, WorkZen connections, entitlements and
-- attendance records are not touched. No data is inserted, so no marker is needed and reruns are harmless.
--
-- Requires gen_random_uuid() (PostgreSQL 13+, or pgcrypto).
-- requestedBy and reviewedBy have NO foreign key, deliberately: deleting a user must not be blocked by, or
-- erase, the request history. See GUIDE licensing-step7.md for the purge cleanup this table needs.

-- UP

BEGIN;

CREATE TABLE IF NOT EXISTS "organization_upgrade_requests" (
  "id"             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "requestedBy"    INTEGER NOT NULL,
  "feature"        VARCHAR(32) NOT NULL,
  "status"         VARCHAR(16) NOT NULL DEFAULT 'PENDING',
  "requestMessage" TEXT,
  "reviewedBy"     INTEGER,
  "reviewedAt"     TIMESTAMP WITH TIME ZONE,
  "reviewNote"     TEXT,
  "createdAt"      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedAt"      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  CONSTRAINT "organization_upgrade_requests_status_check" CHECK ("status" IN ('PENDING', 'APPROVED', 'REJECTED'))
);

-- At most one PENDING request per organization and feature. Enforced by the database, so two simultaneous
-- submissions cannot both succeed.
CREATE UNIQUE INDEX IF NOT EXISTS "organization_upgrade_requests_one_pending"
  ON "organization_upgrade_requests" ("organizationId", "feature")
  WHERE "status" = 'PENDING';

CREATE INDEX IF NOT EXISTS "organization_upgrade_requests_org_created_index"
  ON "organization_upgrade_requests" ("organizationId", "createdAt");

CREATE INDEX IF NOT EXISTS "organization_upgrade_requests_status_index"
  ON "organization_upgrade_requests" ("status");

-- Foreign key to the organization. ON DELETE RESTRICT: an organization cannot be deleted while requests exist.
-- The purge must delete these rows first (see GUIDE licensing-step7.md).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'organization_upgrade_requests_organization_fk'
      AND conrelid = 'organization_upgrade_requests'::regclass
  ) THEN
    ALTER TABLE "organization_upgrade_requests"
      ADD CONSTRAINT "organization_upgrade_requests_organization_fk"
      FOREIGN KEY ("organizationId") REFERENCES "organization_settings" ("id") ON DELETE RESTRICT;
  END IF;
END
$$;

COMMIT;

-- DOWN (commented out; removes only this table, never organizations, users, requests of other tables, or attendance)
-- BEGIN;
-- DROP TABLE IF EXISTS "organization_upgrade_requests";
-- COMMIT;
