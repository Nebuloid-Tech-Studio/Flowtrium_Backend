-- Gives the application's role exactly the manifest. One transaction, rerunnable: run it again after every migration that adds a
-- table for the application. Refuses, and changes nothing, when the role could do more than it should afterwards.
--   psql -X -v ON_ERROR_STOP=1 -v app_role=flowtrium_app -d flowtrium -f 03-grants.sql
\set ON_ERROR_STOP on
\set role_problems pg_temp.application_role_problems
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_temp;
\ir manifest.sql
\ir role-problems.sql
SELECT set_config('flowtrium.app_role', :'app_role', true) AS application_role;
DO $$
DECLARE app name := current_setting('flowtrium.app_role'); g record; found_here text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app) THEN RAISE EXCEPTION 'grants: role % does not exist', app; END IF;
  SELECT string_agg(tbl, ', ') INTO found_here FROM application_manifest WHERE NOT optional AND to_regclass(format('public.%I', tbl)) IS NULL;
  IF found_here IS NOT NULL THEN RAISE EXCEPTION 'grants: tables in the manifest are missing: %', found_here; END IF;

  EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', app);
  EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', app);
  -- TEMPORARY: Sequelize's findOrCreate wraps its INSERT in a temporary function.
  EXECUTE format('GRANT CONNECT, TEMPORARY ON DATABASE %I TO %I', current_database(), app);
  EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', app);
  FOR g IN SELECT tbl, privileges FROM application_manifest WHERE to_regclass(format('public.%I', tbl)) IS NOT NULL ORDER BY tbl LOOP
    EXECUTE format('GRANT %s ON TABLE public.%I TO %I', g.privileges, g.tbl, app);
  END LOOP;
  -- Only the sequences behind the id columns of tables the application inserts into.
  FOR g IN SELECT s.relname FROM pg_class s
             JOIN pg_depend d ON d.classid = 'pg_class'::regclass AND d.objid = s.oid AND d.deptype IN ('a', 'i') AND d.refclassid = 'pg_class'::regclass
             JOIN pg_class t ON t.oid = d.refobjid AND t.relnamespace = 'public'::regnamespace
             JOIN application_manifest m ON m.tbl = t.relname AND m.privileges LIKE '%INSERT%'
            WHERE s.relkind = 'S' AND s.relnamespace = 'public'::regnamespace LOOP
    EXECUTE format('GRANT USAGE ON SEQUENCE public.%I TO %I', g.relname, app);
  END LOOP;

  SELECT string_agg(p, '; ') INTO found_here FROM pg_temp.application_role_problems(app) p;
  IF found_here IS NOT NULL THEN RAISE EXCEPTION 'grants refused: %', found_here; END IF;
  RAISE NOTICE 'granted to %', app;
END $$;
COMMIT;
