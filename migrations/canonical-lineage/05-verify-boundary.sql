-- Read-only. Proves that the application's database role cannot issue, forge, use or bypass approvals.
--   psql -X -v ON_ERROR_STOP=1 -d <database> -v app_role=<the backend's DB_USER> -f 05-verify-boundary.sql
-- If this fails, the approval mechanism protects nothing and the reconciliation must not be run. In particular, a
-- backend that connects as a superuser (DB_USER defaults to postgres) has no boundary at all.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SELECT set_config('flowtrium.app_role', :'app_role', true) AS checked_role;
DO $$
DECLARE app text := current_setting('flowtrium.app_role'); found text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app) THEN RAISE EXCEPTION 'boundary: role % does not exist', app; END IF;
  IF (SELECT rolsuper OR rolcreaterole FROM pg_roles WHERE rolname = app) THEN
    RAISE EXCEPTION 'boundary: % is a superuser or may create roles', app;
  END IF;
  SELECT string_agg(rolname, ', ') INTO found FROM pg_roles
   WHERE rolname IN ('lineage_migration_operator', 'lineage_purge_operator') AND pg_has_role(app, oid, 'MEMBER');
  IF found IS NOT NULL THEN RAISE EXCEPTION 'boundary: % is a member of %', app, found; END IF;
  SELECT string_agg(DISTINCT c.relname, ', ') INTO found FROM pg_class c
   WHERE c.relnamespace = 'public'::regnamespace
     AND c.relname IN ('lineage_operators','lineage_reconciliation_approvals','task_integration_quarantine','design_lineage_links',
                       'design_review_decisions','design_revision_rounds','task_assignment_events')
     AND (pg_has_role(app, c.relowner, 'MEMBER') OR has_table_privilege(app, c.oid, 'DELETE, TRUNCATE')
       OR (c.relname IN ('lineage_operators','lineage_reconciliation_approvals','task_integration_quarantine','design_lineage_links')
           AND has_table_privilege(app, c.oid, 'INSERT, UPDATE')));
  IF found IS NOT NULL THEN RAISE EXCEPTION 'boundary: % owns or can write or erase %', app, found; END IF;
  SELECT string_agg(p.proname, ', ') INTO found FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.proname IN ('lineage_require_operator','issue_lineage_approval','consume_lineage_approval','lineage_reference_counts',
                       'lineage_manifest_fingerprint','lineage_freeze_writes','lineage_enforce_integration_keys','lineage_purge_organization')
     AND has_function_privilege(app, p.oid, 'EXECUTE');
  IF found IS NOT NULL THEN RAISE EXCEPTION 'boundary: % can execute %', app, found; END IF;
  RAISE NOTICE 'boundary verified for %', app;
END $$;
ROLLBACK;
