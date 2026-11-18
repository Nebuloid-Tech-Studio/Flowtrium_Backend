-- Manual attendance entries (approved by a manager or the Owner).
-- Run once on each database (local and Hostinger) before restarting the backend.
-- sequelize.sync() creates new tables but does not change existing columns, so this file is required.

-- Manual sessions have no device, so the device column becomes optional.
ALTER TABLE "attendance_sessions" ALTER COLUMN "agentId" DROP NOT NULL;

-- Where a session came from: a registered device, or an approved manual entry.
ALTER TABLE "attendance_sessions" ADD COLUMN IF NOT EXISTS "source" VARCHAR(10) NOT NULL DEFAULT 'DEVICE';

-- The request an approved manual session came from.
ALTER TABLE "attendance_sessions" ADD COLUMN IF NOT EXISTS "manualEntryId" UUID NULL;
