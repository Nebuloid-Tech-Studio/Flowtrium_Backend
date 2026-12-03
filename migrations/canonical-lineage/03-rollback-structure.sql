-- Removes the structural migration, only while nobody has used it. Run as the administrator with writes stopped.
-- All locks are taken before the check, so nothing can be written between the check and the drops. DROP is used without
-- IF EXISTS: an unexpected schema aborts the whole rollback. Once any approval, decision, round, event, link, quarantine row,
-- canonical or withdrawn reference, or soft-deleted task exists, this refuses; from then on the recovery is forward correction.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_temp;
LOCK TABLE projects, tasks, task_deliverables, task_deliverable_versions, task_integrations, design_lineage_links, design_review_decisions,
  design_revision_rounds, lineage_operators, lineage_reconciliation_approvals, task_assignment_events, task_integration_quarantine
  IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM lineage_reconciliation_approvals) OR EXISTS (SELECT 1 FROM design_review_decisions)
     OR EXISTS (SELECT 1 FROM design_revision_rounds) OR EXISTS (SELECT 1 FROM task_assignment_events)
     OR EXISTS (SELECT 1 FROM design_lineage_links) OR EXISTS (SELECT 1 FROM task_integration_quarantine)
     OR EXISTS (SELECT 1 FROM task_integrations WHERE "referenceKind" IS NOT NULL OR "withdrawnAt" IS NOT NULL)
     OR EXISTS (SELECT 1 FROM tasks WHERE "deletedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'rollback refused: the migration has been used; correct forward instead';
  END IF;
END $$;
DROP EVENT TRIGGER lineage_guard_schema;
DROP TABLE task_assignment_events, design_lineage_links, design_revision_rounds, design_review_decisions, task_integration_quarantine,
  lineage_reconciliation_approvals, lineage_operators;
DROP TRIGGER lineage_check_legacy_copy ON task_integrations;
DROP TRIGGER lineage_check_task_scope ON tasks;
DROP TRIGGER lineage_check_project_scope ON projects;
DROP FUNCTION lineage_purge_organization(uuid, text), lineage_enforce_integration_keys(), lineage_freeze_writes(),
  lineage_reference_counts(uuid[]), lineage_manifest_fingerprint(uuid[], uuid[], uuid[], uuid[]),
  supersede_design_decision(uuid, uuid, text, text, integer, timestamptz), consume_lineage_approval(text, text, text, text),
  issue_lineage_approval(text, text, text, interval), lineage_require_operator(text), lineage_check_legacy_copy(),
  lineage_check_task_scope(), lineage_guard_schema(),
  lineage_check_round(), lineage_check_decision(), lineage_protect_history(), lineage_session_is_member(text),
  lineage_require_application_boundary(), lineage_application_role_problems(name);
ALTER TABLE task_integrations
  DROP CONSTRAINT task_integrations_source_version_fk, DROP CONSTRAINT task_integrations_canonical_design_fk;
-- Only indexes that this migration created (they carry its comment). An equivalent index that was already there is kept.
DO $$
DECLARE i record;
BEGIN
  FOR i IN SELECT c.oid::regclass AS name FROM pg_class c
            WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'i'
              AND obj_description(c.oid, 'pg_class') = 'flowtrium:canonical-lineage' LOOP
    EXECUTE format('DROP INDEX %s', i.name);
  END LOOP;
END $$;
ALTER TABLE task_integrations
  DROP CONSTRAINT task_integrations_withdrawn_shape, DROP CONSTRAINT task_integrations_reference_shape,
  DROP COLUMN "withdrawnBy", DROP COLUMN "withdrawnAt", DROP COLUMN "canonicalDeliverableId", DROP COLUMN "referenceKind";
ALTER TABLE tasks DROP CONSTRAINT tasks_deleted_shape, DROP COLUMN "deletedBy", DROP COLUMN "deletedAt";
-- The privileges from 04-operator-grants.sql. The two group roles belong to the cluster and stay; they can do nothing.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM lineage_migration_operator, lineage_purge_operator;
REVOKE ALL ON SCHEMA public FROM lineage_migration_operator, lineage_purge_operator;
COMMIT;
