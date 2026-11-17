-- Migration: record who assigned each task or subtask.
-- Run against existing databases before starting the server.
-- Existing tasks keep NULL: they fall back to the project manager and Owner for approval.

ALTER TABLE "tasks"
  ADD COLUMN IF NOT EXISTS "assignedBy" INTEGER REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX IF NOT EXISTS "tasks_assigned_by_idx" ON "tasks" ("assignedBy");
