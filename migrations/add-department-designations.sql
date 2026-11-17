-- Migration: job titles per department (User Management > Departments).
-- Run against existing databases before starting the server.
ALTER TABLE "departments"
  ADD COLUMN IF NOT EXISTS "designations" JSONB NOT NULL DEFAULT '[]'::jsonb;
