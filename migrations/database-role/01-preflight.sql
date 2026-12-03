-- Read-only (everything is rolled back). What the cutover would meet: run as postgres and read the whole output.
--   psql -X -v ON_ERROR_STOP=1 -v app_role=flowtrium_app -d flowtrium -f 01-preflight.sql
\set ON_ERROR_STOP on
\pset pager off
BEGIN;
SET LOCAL search_path = public, pg_temp;
\ir manifest.sql
SELECT set_config('flowtrium.app_role', :'app_role', true) AS application_role;

\echo '--- server, database and schema owner'
SELECT current_setting('server_version') AS server, d.datname, pg_get_userbyid(d.datdba) AS database_owner,
       (SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname = 'public') AS schema_owner, d.datacl, 
       (SELECT nspacl FROM pg_namespace WHERE nspname = 'public') AS schema_acl
  FROM pg_database d WHERE d.datname = current_database();
\echo '--- login roles'
SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls, rolconnlimit FROM pg_roles WHERE rolcanlogin ORDER BY 1;
\echo '--- role memberships'
SELECT g.rolname AS granted, m.rolname AS member FROM pg_auth_members a JOIN pg_roles g ON g.oid = a.roleid JOIN pg_roles m ON m.oid = a.member
 WHERE g.rolname !~ '^pg_' ORDER BY 1, 2;
\echo '--- connections to this database'
SELECT usename, application_name, client_addr, COUNT(*) FROM pg_stat_activity WHERE datname = current_database() GROUP BY 1, 2, 3 ORDER BY 1, 2;
\echo '--- owners of tables and sequences in schema public'
SELECT pg_get_userbyid(relowner) AS owner, relkind, COUNT(*) FROM pg_class
 WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p', 'v', 'm', 'S') GROUP BY 1, 2 ORDER BY 1, 2;
\echo '--- rights granted to everyone (PUBLIC) on tables and sequences; expected: none'
SELECT c.relname, a.privilege_type FROM pg_class c, aclexplode(c.relacl) a
 WHERE c.relnamespace = 'public'::regnamespace AND a.grantee = 0 ORDER BY 1, 2;
\echo '--- may everyone create objects in schema public? expected: f'
SELECT EXISTS (SELECT 1 FROM pg_namespace n, aclexplode(COALESCE(n.nspacl, acldefault('n', n.nspowner))) a
                WHERE n.nspname = 'public' AND a.grantee = 0 AND a.privilege_type = 'CREATE') AS public_may_create;
\echo '--- privileged (SECURITY DEFINER) functions; each must fix its search_path and not be open to everyone'
SELECT p.oid::regprocedure AS function, p.proconfig, EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
         WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS open_to_everyone
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE p.prosecdef AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' ORDER BY 1;
\echo '--- default privileges; expected: none for PUBLIC or the application'
SELECT pg_get_userbyid(defaclrole) AS granted_by, defaclnamespace::regnamespace AS schema, defaclobjtype AS kind, defaclacl FROM pg_default_acl;
\echo '--- other databases of this server: may everyone connect? the new role can reach each t until pg_hba.conf says otherwise'
SELECT d.datname, pg_get_userbyid(d.datdba) AS owner, d.datallowconn, EXISTS (
         SELECT 1 FROM aclexplode(COALESCE(d.datacl, acldefault('d', d.datdba))) a WHERE a.grantee = 0 AND a.privilege_type = 'CONNECT') AS everyone_may_connect
  FROM pg_database d WHERE d.datname <> current_database() ORDER BY 1;
\echo '--- connection rules, in the order PostgreSQL uses them: the FIRST match decides'
SELECT line_number, type, database, user_name, address, netmask, auth_method, error FROM pg_hba_file_rules ORDER BY line_number;
\echo '--- tables without a manifest entry: the application will have no access to them'
SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm')
   AND NOT EXISTS (SELECT 1 FROM application_manifest m WHERE m.tbl = c.relname) ORDER BY 1;
\echo '--- rights that would be granted'
SELECT privileges, COUNT(*) AS tables, string_agg(tbl, ', ' ORDER BY tbl) FROM application_manifest
 WHERE to_regclass(format('public.%I', tbl)) IS NOT NULL GROUP BY 1 ORDER BY 1;

DO $$
DECLARE missing text;
BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN RAISE EXCEPTION 'preflight: run as the database administrator'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_setting('flowtrium.app_role')) THEN
    RAISE EXCEPTION 'preflight: role % already exists; choose another name, do not adopt it', current_setting('flowtrium.app_role');
  END IF;
  SELECT string_agg(tbl, ', ') INTO missing FROM application_manifest WHERE NOT optional AND to_regclass(format('public.%I', tbl)) IS NULL;
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'preflight: tables in the manifest are missing: %', missing; END IF;
  RAISE NOTICE 'preflight passed';
END $$;
ROLLBACK;
