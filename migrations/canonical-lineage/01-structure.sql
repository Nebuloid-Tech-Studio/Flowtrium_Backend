-- Model A structural migration. Run as the database administrator (postgres), after 00-roles.sql:
--   psql -X -v ON_ERROR_STOP=1 -d <database> -f 01-structure.sql
-- Before this: the backend that validates the schema at startup is live and uses a restricted role (parts/b-structure.sql explains
-- why; docs/DATABASE_ROLE_CUTOVER.md is the procedure). Additive. No business row is changed.
-- The parts are separate files because A and C build indexes CONCURRENTLY and cannot run in a transaction. If A or C stops, fix the named index and rerun that part
-- alone, then continue with the next one; both parts skip whatever is already correct.
\set ON_ERROR_STOP on
\ir parts/a-keys.sql
\ir parts/b-structure.sql
\ir parts/c-partial-keys.sql
\ir parts/d-validate.sql
