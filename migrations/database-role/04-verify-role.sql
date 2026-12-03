-- Read-only (everything is rolled back). Proves that the role has exactly the manifest and no way to more.
--   psql -X -v ON_ERROR_STOP=1 -v app_role=flowtrium_app -d flowtrium -f 04-verify-role.sql
\set ON_ERROR_STOP on
\set role_problems pg_temp.application_role_problems
BEGIN;
SET LOCAL search_path = public, pg_temp;
\ir manifest.sql
\ir role-problems.sql
SELECT set_config('flowtrium.app_role', :'app_role', true) AS application_role;
DO $$
DECLARE app name := current_setting('flowtrium.app_role'); found_here text;
BEGIN
  SELECT string_agg(p, '; ') INTO found_here FROM pg_temp.application_role_problems(app) p;
  IF found_here IS NOT NULL THEN RAISE EXCEPTION 'role verification failed: %', found_here; END IF;
  -- A wanted right must cover the whole table. An unwanted right must be absent even on a single column.
  -- These inquiries include effective inherited and PUBLIC grants; inspecting relacl alone does not.
  SELECT string_agg(format('%s on %s (%s)', right_name, relname, CASE WHEN wanted THEN 'missing' ELSE 'not in the manifest' END), ', ')
    INTO found_here
    FROM (SELECT c.relname, p.right_name, COALESCE(m.privileges LIKE '%' || p.right_name || '%', false) AS wanted,
                 has_table_privilege(app, c.oid, p.right_name) AS held,
                 CASE WHEN p.right_name = 'DELETE' THEN has_table_privilege(app, c.oid, p.right_name)
                      ELSE has_any_column_privilege(app, c.oid, p.right_name) END AS any_held
            FROM pg_class c CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) p(right_name)
            LEFT JOIN application_manifest m ON m.tbl = c.relname
           WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm')) x
   WHERE (wanted AND NOT held) OR (NOT wanted AND any_held);
  IF found_here IS NOT NULL THEN RAISE EXCEPTION 'role verification failed: %', found_here; END IF;
  RAISE NOTICE 'role % verified', app;
END $$;
ROLLBACK;
