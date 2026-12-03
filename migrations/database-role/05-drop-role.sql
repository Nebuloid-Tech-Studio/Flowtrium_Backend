-- Undoes the cutover after the backend is back on its previous login. Refuses while the role is connected, and once the
-- canonical-lineage schema is in place: that schema needs a restricted role, so recovery from there is forward only.
--   psql -X -v ON_ERROR_STOP=1 -v app_role=flowtrium_app -d flowtrium -f 05-drop-role.sql
\set ON_ERROR_STOP on
BEGIN;
SELECT set_config('flowtrium.app_role', :'app_role', true) AS application_role;
DO $$
DECLARE app name := current_setting('flowtrium.app_role');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app AND rolcanlogin AND NOT rolsuper) THEN
    RAISE EXCEPTION 'drop refused: % is not a restricted login role', app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_event_trigger WHERE evtname = 'lineage_guard_schema') THEN
    RAISE EXCEPTION 'drop refused: the canonical-lineage schema requires a restricted application role';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_stat_activity WHERE usename = app) THEN RAISE EXCEPTION 'drop refused: % is still connected', app; END IF;
  EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', app);
  EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', app);
  EXECUTE format('REVOKE ALL ON SCHEMA public FROM %I', app);
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM %I', current_database(), app);
  EXECUTE format('DROP ROLE %I', app); -- fails, and undoes everything above, if the role still holds anything anywhere
END $$;
COMMIT;
