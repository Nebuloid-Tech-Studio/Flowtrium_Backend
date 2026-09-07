-- Migration: Create user_google_calendar_credentials table
-- Stores per-user Google Calendar OAuth tokens.
-- Each Flowtrium user has their own Google identity for Calendar within their organization.
-- Run against existing databases before starting the server.
-- New databases created by sequelize.sync() will include this table automatically.

-- UP
CREATE TABLE IF NOT EXISTS "user_google_calendar_credentials" (
  "id"                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "userId"                 INTEGER NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "organizationId"         UUID NOT NULL REFERENCES "organization_settings"("id") ON DELETE CASCADE,
  "encryptedAccessToken"   TEXT,
  "encryptedRefreshToken"  TEXT,
  "tokenExpiresAt"         TIMESTAMP WITH TIME ZONE,
  "scopes"                 TEXT,
  "status"                 VARCHAR(50) NOT NULL DEFAULT 'CONNECTED',
  "createdAt"              TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedAt"              TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

-- One credential per user per organization
CREATE UNIQUE INDEX IF NOT EXISTS "user_google_calendar_credentials_user_org_unique"
  ON "user_google_calendar_credentials" ("userId", "organizationId");

-- Fast lookup by userId
CREATE INDEX IF NOT EXISTS "user_google_calendar_credentials_user_id_index"
  ON "user_google_calendar_credentials" ("userId");

-- Fast lookup by organizationId
CREATE INDEX IF NOT EXISTS "user_google_calendar_credentials_org_id_index"
  ON "user_google_calendar_credentials" ("organizationId");

-- DOWN
-- Uncomment and run to rollback:
-- DROP INDEX IF EXISTS "user_google_calendar_credentials_user_id_index";
-- DROP INDEX IF EXISTS "user_google_calendar_credentials_user_org_unique";
-- DROP TABLE IF EXISTS "user_google_calendar_credentials";
