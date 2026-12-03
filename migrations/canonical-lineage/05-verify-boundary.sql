-- Read-only. Proves that the application's database role cannot issue, forge, use or bypass approvals.
--   psql -X -v ON_ERROR_STOP=1 -d <database> -v app_role=<the backend's DB_USER> -f 05-verify-boundary.sql
-- If this fails, the approval mechanism protects nothing and the reconciliation must not be run. In particular, a
-- backend that connects as a superuser (DB_USER defaults to postgres) has no boundary at all. The reconciliation repeats this check
-- itself, for every role that can write tasks, and also refuses while an unexpected login is connected.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SELECT set_config('flowtrium.app_role', :'app_role', true) AS checked_role;
DO $$
DECLARE app text := current_setting('flowtrium.app_role'); found text;
BEGIN
  SELECT string_agg(p, '; ') INTO found FROM public.lineage_application_role_problems(app::name) p;
  IF found IS NOT NULL THEN RAISE EXCEPTION 'boundary: %', found; END IF;
  RAISE NOTICE 'boundary verified for %', app;
END $$;
ROLLBACK;
