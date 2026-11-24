-- Migration: WorkZen live screens (owner identity links and live sessions)
-- Creates two new tables. Nothing existing is altered or dropped.
-- Safe to run more than once (IF NOT EXISTS everywhere).
--
-- Run it BEFORE starting a backend that contains this feature: sequelize.sync() would otherwise create the tables
-- from the models without the constraints below.
--
-- Like the other WorkZen tables these have no foreign keys; organization purge and user deletion clean them up in
-- services/deletion.service.ts.
--
-- Rollback (only after the feature flag is off and no live session is running; it deletes link and session history):
--   DROP TABLE IF EXISTS "workzen_live_sessions";
--   DROP TABLE IF EXISTS "workzen_viewer_links";

-- UP

BEGIN;

CREATE TABLE IF NOT EXISTS "workzen_viewer_links" (
  "id"                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organizationId"    UUID NOT NULL,
  "connectionId"      UUID NOT NULL,
  "userId"            INTEGER NOT NULL,
  "status"            VARCHAR(16) NOT NULL DEFAULT 'PENDING',
  "workzenRequestId"  VARCHAR(64),
  "encryptedVerifier" TEXT,
  "requestExpiresAt"  TIMESTAMP WITH TIME ZONE,
  "linkedAt"          TIMESTAMP WITH TIME ZONE,
  "lastVerifiedAt"    TIMESTAMP WITH TIME ZONE,
  "revokedAt"         TIMESTAMP WITH TIME ZONE,
  "revokeReason"      VARCHAR(64),
  "revokeAttempts"    INTEGER NOT NULL DEFAULT 0,
  "nextRevokeAt"      TIMESTAMP WITH TIME ZONE,
  "lastErrorCode"     VARCHAR(64),
  "createdAt"         TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedAt"         TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  CONSTRAINT "workzen_viewer_links_status_check"
    CHECK ("status" IN ('PENDING', 'ACTIVE', 'REVOKING', 'REVOKED', 'EXPIRED'))
);

-- One open link per Owner and connection. REVOKING counts as open.
CREATE UNIQUE INDEX IF NOT EXISTS "workzen_viewer_links_open_unique"
  ON "workzen_viewer_links" ("connectionId", "userId")
  WHERE "status" IN ('PENDING', 'ACTIVE', 'REVOKING');

CREATE INDEX IF NOT EXISTS "workzen_viewer_links_org_status_index"
  ON "workzen_viewer_links" ("organizationId", "status");

CREATE INDEX IF NOT EXISTS "workzen_viewer_links_revoke_due_index"
  ON "workzen_viewer_links" ("status", "nextRevokeAt");

CREATE TABLE IF NOT EXISTS "workzen_live_sessions" (
  "id"               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organizationId"   UUID NOT NULL,
  "connectionId"     UUID NOT NULL,
  "viewerLinkId"     UUID NOT NULL,
  "ownerUserId"      INTEGER NOT NULL,
  "employeeUserId"   INTEGER NOT NULL,
  "workzenSessionId" VARCHAR(64) NOT NULL,
  "status"           VARCHAR(16) NOT NULL DEFAULT 'ACTIVE',
  "startedAt"        TIMESTAMP WITH TIME ZONE NOT NULL,
  "expiresAt"        TIMESTAMP WITH TIME ZONE NOT NULL,
  "endedAt"          TIMESTAMP WITH TIME ZONE,
  "endReason"        VARCHAR(64),
  "stopAttempts"     INTEGER NOT NULL DEFAULT 0,
  "nextStopAt"       TIMESTAMP WITH TIME ZONE,
  "createdAt"        TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedAt"        TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  CONSTRAINT "workzen_live_sessions_status_check"
    CHECK ("status" IN ('ACTIVE', 'STOPPING', 'ENDED'))
);

CREATE UNIQUE INDEX IF NOT EXISTS "workzen_live_sessions_remote_unique"
  ON "workzen_live_sessions" ("connectionId", "workzenSessionId");

CREATE INDEX IF NOT EXISTS "workzen_live_sessions_org_status_index"
  ON "workzen_live_sessions" ("organizationId", "status");

CREATE INDEX IF NOT EXISTS "workzen_live_sessions_link_status_index"
  ON "workzen_live_sessions" ("viewerLinkId", "status");

CREATE INDEX IF NOT EXISTS "workzen_live_sessions_stop_due_index"
  ON "workzen_live_sessions" ("status", "nextStopAt");

COMMIT;
