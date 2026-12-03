-- What an operator may touch directly. Run by the administrator after 01-structure.sql. Rerunnable.
-- Nobody receives UPDATE, DELETE or TRUNCATE on history, or any write on approvals or the operator registry.
\set ON_ERROR_STOP on
BEGIN;
GRANT USAGE ON SCHEMA public TO lineage_migration_operator, lineage_purge_operator;
GRANT SELECT ON projects, project_statuses, tasks, task_statuses, task_deliverables, task_deliverable_versions, task_integrations,
  design_revision_subtasks, design_lineage_links, design_review_decisions, design_revision_rounds, task_integration_quarantine,
  lineage_reconciliation_approvals TO lineage_migration_operator;
GRANT UPDATE ("statusId", "updatedBy", "updatedAt", "deletedAt", "deletedBy") ON tasks TO lineage_migration_operator;
GRANT INSERT, DELETE ON task_integrations TO lineage_migration_operator;
GRANT INSERT ON task_activity_logs, task_integration_quarantine, design_lineage_links, design_review_decisions,
  design_revision_rounds TO lineage_migration_operator;
GRANT EXECUTE ON FUNCTION issue_lineage_approval(text, text, text, interval), consume_lineage_approval(text, text, text, text)
  TO lineage_migration_operator, lineage_purge_operator;
GRANT EXECUTE ON FUNCTION lineage_manifest_fingerprint(uuid[], uuid[], uuid[], uuid[]), lineage_reference_counts(uuid[]),
  lineage_freeze_writes(), lineage_enforce_integration_keys() TO lineage_migration_operator;
GRANT EXECUTE ON FUNCTION lineage_purge_organization(uuid, text) TO lineage_purge_operator;
COMMIT;
