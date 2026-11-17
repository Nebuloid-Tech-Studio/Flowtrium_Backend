-- Migration: folders and versions for project files (Files & Assets).
-- Run against existing databases before starting the server.
-- The "project_file_folders" table itself is created by sequelize.sync().

-- 1) Which folder a project file sits in (NULL = top level).
ALTER TABLE "project_attachments"
  ADD COLUMN IF NOT EXISTS "folderId" UUID;

-- 2) Versions: every version of a file points at version 1's id (NULL on version 1 itself).
ALTER TABLE "project_attachments"
  ADD COLUMN IF NOT EXISTS "versionGroupId" UUID;

ALTER TABLE "project_attachments"
  ADD COLUMN IF NOT EXISTS "versionNumber" INTEGER NOT NULL DEFAULT 1;

CREATE INDEX IF NOT EXISTS "project_attachments_version_group_idx"
  ON "project_attachments" ("versionGroupId");
