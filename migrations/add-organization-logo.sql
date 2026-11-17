-- Migration: organization logo (Settings > Organization > Change Logo).
-- Run against existing databases before starting the server.
ALTER TABLE "organization_settings"
  ADD COLUMN IF NOT EXISTS "logoUrl" VARCHAR(500);
