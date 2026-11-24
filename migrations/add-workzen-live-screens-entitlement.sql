-- Existing entitlement rows and all other feature grants remain untouched. Missing rows are denied by the API.
-- Seed existing organizations as disabled; reruns never overwrite an explicit grant.
BEGIN;
INSERT INTO "organization_entitlements" ("id", "organizationId", "feature", "status", "createdAt", "updatedAt")
SELECT gen_random_uuid(), "id", 'WORKZEN_LIVE_SCREENS', 'DISABLED', NOW(), NOW()
FROM "organization_settings"
ON CONFLICT ("organizationId", "feature") DO NOTHING;
COMMIT;
