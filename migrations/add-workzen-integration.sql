-- Migration: WorkZen attendance integration foundation
-- Creates three new tables. Nothing existing is altered or dropped.
-- Safe to run more than once (IF NOT EXISTS everywhere).
-- Run against existing databases before starting the server. New databases created by
-- sequelize.sync() get these tables automatically.
--
-- These tables deliberately have no foreign-key constraints, to match the Sequelize models.
-- Organization purge and user deletion clean them up in services/deletion.service.ts.

-- UP

-- One WorkZen link per Flowtrium organization. Credentials are AES-GCM encrypted.
CREATE TABLE IF NOT EXISTS "workzen_connections" (
  "id"                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organizationId"           UUID NOT NULL,
  "status"                   VARCHAR(32) NOT NULL DEFAULT 'CONNECTED',
  "workzenOrganizationId"    VARCHAR(255),
  "workzenOrganizationName"  VARCHAR(255),
  "scopes"                   TEXT,
  "encryptedCredentials"     TEXT,
  "accessTokenExpiresAt"     TIMESTAMP WITH TIME ZONE,
  "connectedByUserId"        INTEGER,
  "connectedAt"              TIMESTAMP WITH TIME ZONE,
  "lastSuccessfulSyncAt"     TIMESTAMP WITH TIME ZONE,
  "lastAttemptedSyncAt"      TIMESTAMP WITH TIME ZONE,
  "syncStatus"               VARCHAR(32),
  "lastErrorCode"            VARCHAR(64),
  "disconnectedAt"           TIMESTAMP WITH TIME ZONE,
  "createdAt"                TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedAt"                TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS "workzen_connections_organization_id_unique"
  ON "workzen_connections" ("organizationId");

CREATE INDEX IF NOT EXISTS "workzen_connections_status_index"
  ON "workzen_connections" ("status");

-- Pending authorisations. Each row is single-use (consumedAt) and expires after 10 minutes.
CREATE TABLE IF NOT EXISTS "workzen_oauth_states" (
  "id"                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "stateHash"          VARCHAR(64) NOT NULL,
  "organizationId"     UUID NOT NULL,
  "userId"             INTEGER NOT NULL,
  "encryptedVerifier"  TEXT NOT NULL,
  "expiresAt"          TIMESTAMP WITH TIME ZONE NOT NULL,
  "consumedAt"         TIMESTAMP WITH TIME ZONE,
  "createdAt"          TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedAt"          TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS "workzen_oauth_states_state_hash_unique"
  ON "workzen_oauth_states" ("stateHash");

CREATE INDEX IF NOT EXISTS "workzen_oauth_states_expires_at_index"
  ON "workzen_oauth_states" ("expiresAt");

-- Flowtrium user <-> WorkZen employee links within one connection.
CREATE TABLE IF NOT EXISTS "workzen_employee_mappings" (
  "id"                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organizationId"     UUID NOT NULL,
  "connectionId"       UUID NOT NULL,
  "userId"             INTEGER,
  "workzenEmployeeId"  VARCHAR(255),
  "status"             VARCHAR(32) NOT NULL DEFAULT 'NEEDS_REVIEW',
  "method"             VARCHAR(32),
  "confirmedAt"        TIMESTAMP WITH TIME ZONE,
  "confirmedByUserId"  INTEGER,
  "createdAt"          TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedAt"          TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

-- A WorkZen employee can be mapped to at most one Flowtrium user per connection.
CREATE UNIQUE INDEX IF NOT EXISTS "workzen_mappings_employee_unique"
  ON "workzen_employee_mappings" ("connectionId", "workzenEmployeeId");

-- A Flowtrium user has at most one mapping per connection.
CREATE UNIQUE INDEX IF NOT EXISTS "workzen_mappings_user_unique"
  ON "workzen_employee_mappings" ("connectionId", "userId");

CREATE INDEX IF NOT EXISTS "workzen_mappings_organization_id_index"
  ON "workzen_employee_mappings" ("organizationId");
