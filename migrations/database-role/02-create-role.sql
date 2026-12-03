-- Creates the application's login role without a password, so nobody can use it yet. Cluster level; run once, as postgres.
--   psql -X -v ON_ERROR_STOP=1 -v app_role=flowtrium_app -d flowtrium -f 02-create-role.sql
-- The password is set separately and is never part of a file in Git (docs/DATABASE_ROLE_CUTOVER.md).
\set ON_ERROR_STOP on
SELECT format('DO $stop$ BEGIN RAISE EXCEPTION %L; END $stop$', 'role ' || :'app_role' || ' already exists; choose another name, do not adopt it')
 WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_role')
\gexec
SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT PASSWORD NULL', :'app_role')
\gexec
