-- Migration: Add attachmentType column to task_attachments
-- Run against existing databases before starting the server.
-- New databases created by sequelize.sync() will include this column automatically.

-- Create the enum type if it doesn't exist
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'enum_task_attachments_attachmentType') THEN
    CREATE TYPE "enum_task_attachments_attachmentType" AS ENUM ('FILE', 'DESIGN', 'LINK');
  END IF;
END
$$;

-- Add the column with a default so existing rows get 'FILE'
ALTER TABLE "task_attachments"
  ADD COLUMN "attachmentType" "enum_task_attachments_attachmentType"
  NOT NULL DEFAULT 'FILE';
