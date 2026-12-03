-- Read-only. Run once in EVERY OTHER database of the server: could the application's role reach anything there?
--   psql -X -v ON_ERROR_STOP=1 -v app_role=flowtrium_app -d <other database> -f 06-other-database.sql
-- It prints names of objects, never their content, and changes nothing. A finding is for the owner of that database; do not change
-- it for Flowtrium's sake. The connection rules in docs/DATABASE_ROLE_CUTOVER.md keep the role out regardless of findings.
-- Before the role exists, run it with the name "public": it then shows what everyone can reach.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SELECT set_config('flowtrium.app_role', :'app_role', true) AS checked_role, current_database() AS checked_database;
DO $$
DECLARE app text := current_setting('flowtrium.app_role'); found_here text; problems text[] := '{}';
BEGIN
  SELECT string_agg(format('%s.%s', n.nspname, c.relname), ', ' ORDER BY 1) INTO found_here
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
     AND has_schema_privilege(app, n.oid, 'USAGE')
     AND (has_table_privilege(app, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') OR has_any_column_privilege(app, c.oid, 'SELECT, INSERT, UPDATE'));
  IF found_here IS NOT NULL THEN problems := problems || format('can use tables %s', found_here); END IF;

  SELECT string_agg(n.nspname, ', ') INTO found_here FROM pg_namespace n
   WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND has_schema_privilege(app, n.oid, 'CREATE');
  IF found_here IS NOT NULL THEN problems := problems || format('can create objects in schema %s', found_here); END IF;
  IF has_database_privilege(app, current_database(), 'CREATE') THEN problems := problems || 'can create schemas'::text; END IF;

  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO found_here FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE p.prosecdef AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
     AND has_schema_privilege(app, n.oid, 'USAGE') AND has_function_privilege(app, p.oid, 'EXECUTE');
  IF found_here IS NOT NULL THEN problems := problems || format('can run privileged functions %s', found_here); END IF;

  SELECT string_agg(DISTINCT pg_get_userbyid(d.defaclrole)::text, ', ') INTO found_here FROM pg_default_acl d, aclexplode(d.defaclacl) a
   WHERE d.defaclobjtype IN ('r', 'S') AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) = app);
  IF found_here IS NOT NULL THEN problems := problems || format('will be able to use future tables of %s', found_here); END IF;

  IF cardinality(problems) > 0 THEN RAISE EXCEPTION 'isolation: in database % the role % %', current_database(), app, array_to_string(problems, '; '); END IF;
  RAISE NOTICE 'isolation: % has no access to the objects of database %', app, current_database();
END $$;
ROLLBACK;
