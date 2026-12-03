-- Operator roles. Cluster level; run once by the database administrator before 01-structure.sql. Rerunnable.
-- Both are NOLOGIN groups. A person becomes an operator when the administrator
--   1. creates a personal login for them:   CREATE ROLE <login> LOGIN PASSWORD '...';
--   2. grants the group:                    GRANT lineage_migration_operator TO <login>;
--   3. registers the login to their application account (after 01-structure.sql):
--        INSERT INTO lineage_operators ("loginRole", "userId") VALUES ('<login>', <users.id>);
-- The application's own database role must never be a member, a superuser, or the owner of the lineage tables.
-- 05-verify-boundary.sql checks that.
\set ON_ERROR_STOP on
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lineage_migration_operator') THEN
    CREATE ROLE lineage_migration_operator NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lineage_purge_operator') THEN
    CREATE ROLE lineage_purge_operator NOLOGIN;
  END IF;
END $$;
