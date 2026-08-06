-- Migration: Add LINK attachnt support to task_attachments
-- Run against existing databases before starting the server.
-- New databases created by sequelize.sync() will include these columns and index automatically.

-- 1) Add a nullable `url` column so LINK attachments can store the target URL
--    without a stored file (storageKey remains NULL).
ALTER TABLE "task_attachments"
  ADD COLUMN IF NOT EXISTS "url" VARCHAR(2048);

-- 2) File-backed metadata is only required for FILE/DESIGN uploads. LINK
--    attachments store storageKey/mimeType/fileSize as NULL.
ALTER TABLE "task_attachments"
  ALTER COLUMN "fileName" DROP NOT NULL,
  ALTER COLUMN "storageKey" DROP NOT NULL,
  ALTER COLUMN "mimeType" DROP NOT NULL,
  ALTER COLUMN "fileSize" DROP NOT NULL;

-- 3) Composite index for review-page lookups (taskId + attachmentType).
--    Every review page filters by taskId + attachmentType, so this keeps
--    lookups fast even with millions of attachments across organizations.
CREATE INDEX IF NOT EXISTS "task_attachments_task_type_idx"
  ON "task_attachments" ("taskId", "attachmentType");