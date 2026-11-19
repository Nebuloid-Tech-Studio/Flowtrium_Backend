-- Migration: WorkZen webhook subscriptions and received events
-- Creates two new tables. Nothing existing is altered or dropped.
-- Safe to run more than once (IF NOT EXISTS everywhere).
-- Run after add-workzen-integration.sql. New databases created by sequelize.sync() get these
-- tables automatically.
--
-- No foreign keys, to match the Sequelize models. Organization purge removes these rows in
-- services/deletion.service.ts.

-- UP

-- One WorkZen webhook subscription per connection. Signing secrets are AES-GCM encrypted.
CREATE TABLE IF NOT EXISTS "workzen_webhook_subscriptions" (
  "id"                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "connectionId"             UUID NOT NULL,
  "organizationId"           UUID NOT NULL,
  "workzenSubscriptionId"    VARCHAR(255) NOT NULL,
  "encryptedSecret"          TEXT NOT NULL,
  "previousEncryptedSecret"  TEXT,
  "previousSecretExpiresAt"  TIMESTAMP WITH TIME ZONE,
  "lastSequence"             BIGINT NOT NULL DEFAULT 0,
  "createdAt"                TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedAt"                TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS "workzen_webhook_subscriptions_connection_unique"
  ON "workzen_webhook_subscriptions" ("connectionId");

CREATE UNIQUE INDEX IF NOT EXISTS "workzen_webhook_subscriptions_remote_unique"
  ON "workzen_webhook_subscriptions" ("workzenSubscriptionId");

-- One row per verified WorkZen event. The unique event id makes redelivery harmless.
-- The event payload is deliberately not stored.
CREATE TABLE IF NOT EXISTS "workzen_webhook_events" (
  "id"              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "connectionId"    UUID NOT NULL,
  "organizationId"  UUID NOT NULL,
  "eventId"         VARCHAR(255) NOT NULL,
  "eventType"       VARCHAR(64) NOT NULL,
  "sequence"        BIGINT NOT NULL,
  "occurredAt"      TIMESTAMP WITH TIME ZONE NOT NULL,
  "outcome"         VARCHAR(24) NOT NULL,
  "createdAt"       TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedAt"       TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS "workzen_webhook_events_event_id_unique"
  ON "workzen_webhook_events" ("eventId");

CREATE INDEX IF NOT EXISTS "workzen_webhook_events_connection_sequence_index"
  ON "workzen_webhook_events" ("connectionId", "sequence");
