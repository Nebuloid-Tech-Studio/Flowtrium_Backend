-- Migration: support tickets (Help & Support), Step 9
-- UNTESTED and NOT EXECUTED. Review, take a database backup, then apply by hand with ON_ERROR_STOP:
--   psql -h localhost -U postgres -d flowtrium -v ON_ERROR_STOP=1 -f migrations/add-support-tickets.sql
-- Do NOT run it inside an outer transaction (psql -1); this file opens its own.
--
-- Creates two new tables, their CHECK constraints and indexes, and two foreign keys, both ON DELETE RESTRICT:
--   support_tickets.organizationId -> organization_settings(id)
--   support_ticket_messages.ticketId -> support_tickets(id)
-- Nothing existing is altered, dropped or deleted. No data is inserted, so reruns are harmless.
--
-- createdBy, assignedTo and senderId have NO foreign key, deliberately: a deleted user must not erase history
-- or be blocked by it. See GUIDE licensing-step9.md for the organization purge order this requires.
-- Requires gen_random_uuid() (PostgreSQL 13+, or pgcrypto).

-- UP

BEGIN;

CREATE TABLE IF NOT EXISTS "support_tickets" (
  "id"             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "createdBy"      INTEGER NOT NULL,
  "assignedTo"     INTEGER,
  "category"       VARCHAR(32) NOT NULL,
  "subject"        VARCHAR(150) NOT NULL,
  "status"         VARCHAR(16) NOT NULL DEFAULT 'OPEN',
  "priority"       VARCHAR(16) NOT NULL DEFAULT 'NORMAL',
  "resolvedAt"     TIMESTAMP WITH TIME ZONE,
  "closedAt"       TIMESTAMP WITH TIME ZONE,
  "createdAt"      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedAt"      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  CONSTRAINT "support_tickets_category_check"
    CHECK ("category" IN ('TECHNICAL_ISSUE', 'ACCOUNT_ACCESS', 'WORKZEN', 'BILLING', 'OTHER')),
  CONSTRAINT "support_tickets_status_check"
    CHECK ("status" IN ('OPEN', 'IN_PROGRESS', 'WAITING_FOR_CUSTOMER', 'RESOLVED', 'CLOSED')),
  CONSTRAINT "support_tickets_priority_check"
    CHECK ("priority" IN ('NORMAL'))
);

CREATE TABLE IF NOT EXISTS "support_ticket_messages" (
  "id"        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "ticketId"  UUID NOT NULL,
  "senderId"  INTEGER NOT NULL,
  "message"   TEXT NOT NULL,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  CONSTRAINT "support_ticket_messages_message_check" CHECK (length("message") > 0)
);

CREATE INDEX IF NOT EXISTS "support_tickets_org_updated_index"
  ON "support_tickets" ("organizationId", "updatedAt");

CREATE INDEX IF NOT EXISTS "support_tickets_org_creator_index"
  ON "support_tickets" ("organizationId", "createdBy");

CREATE INDEX IF NOT EXISTS "support_tickets_status_index"
  ON "support_tickets" ("status");

CREATE INDEX IF NOT EXISTS "support_tickets_category_index"
  ON "support_tickets" ("category");

CREATE INDEX IF NOT EXISTS "support_ticket_messages_ticket_created_index"
  ON "support_ticket_messages" ("ticketId", "createdAt");

-- Foreign keys. PostgreSQL has no "ADD CONSTRAINT IF NOT EXISTS", so each is checked first.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'support_tickets_organization_fk' AND conrelid = 'support_tickets'::regclass
  ) THEN
    ALTER TABLE "support_tickets"
      ADD CONSTRAINT "support_tickets_organization_fk"
      FOREIGN KEY ("organizationId") REFERENCES "organization_settings" ("id") ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'support_ticket_messages_ticket_fk' AND conrelid = 'support_ticket_messages'::regclass
  ) THEN
    ALTER TABLE "support_ticket_messages"
      ADD CONSTRAINT "support_ticket_messages_ticket_fk"
      FOREIGN KEY ("ticketId") REFERENCES "support_tickets" ("id") ON DELETE RESTRICT;
  END IF;
END
$$;

COMMIT;

-- DOWN (commented out; removes only these two tables, never organizations, users or other data)
-- BEGIN;
-- DROP TABLE IF EXISTS "support_ticket_messages";
-- DROP TABLE IF EXISTS "support_tickets";
-- COMMIT;
