-- Part D: validates existing rows. Takes no lock that blocks reads or writes. Safe to rerun.
-- The three legacy integration keys (parent, subtask, copy) are NOT created by the structural migration: the
-- deployed backend still hard-deletes tasks and purges organisations without touching task_integrations, and
-- those keys would break that. lineage_enforce_integration_keys() adds them inside the reconciliation.
\set ON_ERROR_STOP on
ALTER TABLE public.tasks VALIDATE CONSTRAINT tasks_parent_same_project_fk;
ALTER TABLE public.tasks VALIDATE CONSTRAINT tasks_project_same_organization_fk;
ALTER TABLE public.task_integrations VALIDATE CONSTRAINT task_integrations_canonical_design_fk;
ALTER TABLE public.task_integrations VALIDATE CONSTRAINT task_integrations_source_version_fk;
