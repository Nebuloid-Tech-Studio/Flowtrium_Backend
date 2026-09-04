-- Migration: Create organization_chat_spaces table
-- Maps each Flowtrium organization to exactly one Google Chat space.
-- Run against existing databases before starting the server.
-- New databases created by sequelize.sync() will include this table automatically.

-- UP
CREATE TABLE IF NOT EXISTS "organization_chat_spaces" (
  "id"              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organizationId"  UUID NOT NULL REFERENCES "organization_settings"("id") ON DELETE CASCADE,
  "provider"        VARCHAR(50) NOT NULL DEFAULT 'GOOGLE_CHAT',
  "spaceId"         VARCHAR(255) NOT NULL,
  "displayName"     VARCHAR(255),
  "spaceType"       VARCHAR(50),
  "spaceState"      VARCHAR(50) NOT NULL DEFAULT 'ACTIVE',
  "createdAt"       TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedAt"       TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

-- One organization → one chat space (enforces single-space-per-org architecture)
CREATE UNIQUE INDEX IF NOT EXISTS "organization_chat_spaces_organization_id_unique"
  ON "organization_chat_spaces" ("organizationId");

-- Fast lookup by Google Chat spaceId (for webhook/event routing in Phase 2)
CREATE INDEX IF NOT EXISTS "organization_chat_spaces_space_id_index"
  ON "organization_chat_spaces" ("spaceId");

-- DOWN
-- Uncomment and run to rollback:
-- DROP INDEX IF EXISTS "organization_chat_spaces_space_id_index";
-- DROP INDEX IF EXISTS "organization_chat_spaces_organization_id_unique";
-- DROP TABLE IF EXISTS "organization_chat_spaces";
