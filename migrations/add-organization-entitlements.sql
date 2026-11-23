-- Migration: organization feature entitlements (WorkZen licensing foundation), Step 2
-- UNTESTED and NOT EXECUTED. Review, take a database backup, then apply by hand with ON_ERROR_STOP:
--   psql -h localhost -U postgres -d flowtrium -v ON_ERROR_STOP=1 -f migrations/add-organization-entitlements.sql
-- Do NOT run it inside an outer transaction (psql -1); this file opens its own.
--
-- Supported starting points (anything else FAILS CLOSED with an error and changes nothing):
--   A. Neither table exists. The migration creates both.
--   B. organization_entitlements exists exactly as sequelize.sync() creates it from the model: every column present
--      with the model's types and NOT NULL rules, a primary key on id, and the two indexes, but NO database defaults
--      for id/createdAt/updatedAt, NO status CHECK and NO foreign key. The migration adds only those missing pieces.
--   C. A completed or partly completed earlier run of this same migration.
-- It does NOT try to repair arbitrary schema drift. A column with the wrong type or length, a missing or changed
-- key, an unusual index, constraint or marker table, or bad data stops the run with an error that says what to fix.
--
-- What it does:
--   1. Creates table organization_entitlements if it is missing.
--   2. Verifies every column (type, exact length, NOT NULL or nullable) and the primary key.
--   3. Adds the missing database defaults, the status CHECK, the two indexes and the foreign key if absent, and
--      verifies each one precisely, whether this run or an earlier one created it.
--   4. Creates and verifies a marker table, organization_entitlement_markers, that records one-time data steps.
--   5. Grandfathers WORKZEN for existing organizations, ONCE. The marker decides whether that has happened.
-- No row, organization, WorkZen connection, token, attendance row or user is altered or deleted. Nothing is dropped.
-- Only missing defaults, one missing column (revokedBy), a missing CHECK, missing indexes and a missing foreign key
-- may be ADDED. A session-local temporary probe table is created for comparing the CHECK definition; PostgreSQL
-- removes it when the session ends, and it is never part of your data.
--
-- Rerunning: once the marker exists, the grandfathering step never inserts or changes an entitlement, so a rerun
-- cannot duplicate a row or re-enable a revoked one. Even on the first run, ON CONFLICT DO NOTHING never overwrites an
-- existing ENABLED or DISABLED row.
--
-- Requires gen_random_uuid() (PostgreSQL 13+, or pgcrypto). The WorkZen migrations already rely on it.
-- The foreign key is RESTRICT on purpose: an organization cannot be deleted while entitlement rows
-- still point to it. The purge in services/deletion.service.ts deletes those rows first.
-- If this migration stops with an error, the whole transaction is rolled back and nothing is changed; see GUIDE,
-- "Rollback and failure". The error text says what to fix.

-- UP

BEGIN;

-- Schema guard. This must be the first statement that does anything, before any table is created or altered.
-- The checks below look tables up by name in the current schema, and the unqualified table names in the rest of
-- this file follow the search path. They only agree when the current schema is "public" (for example, a schema named
-- after the database user, such as "postgres", would otherwise be used first). Anything else stops the run here.
DO $schema_guard$
BEGIN
  IF current_schema() IS DISTINCT FROM 'public' THEN
    RAISE EXCEPTION 'Migration stopped: the current schema is "%" but "public" is required. Nothing was changed.', current_schema();
  END IF;
END
$schema_guard$;

-- Fail with an error instead of waiting forever if another session holds a conflicting lock (for example a running
-- backend). Stop the backend before running this migration.
SET LOCAL lock_timeout = '15s';

-- ---------------------------------------------------------------------------------------------------------------
-- 1. Table. On a fresh database this creates the full, correct table. If the table already exists, this is skipped
--    and the checks and repairs below apply.
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "organization_entitlements" (
  "id"             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "feature"        VARCHAR(32) NOT NULL,
  "status"         VARCHAR(16) NOT NULL DEFAULT 'ENABLED',
  "grantedBy"      INTEGER,
  "grantedAt"      TIMESTAMP WITH TIME ZONE,
  "revokedBy"      INTEGER,
  "revokedAt"      TIMESTAMP WITH TIME ZONE,
  "notes"          TEXT,
  "createdAt"      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedAt"      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  CONSTRAINT "organization_entitlements_status_check" CHECK ("status" IN ('ENABLED', 'DISABLED'))
);

-- The first draft of this table lacked revokedBy, so that one column may be added to an existing table (existing
-- rows get NULL). Every other column must already be present; the next step verifies it.
ALTER TABLE "organization_entitlements" ADD COLUMN IF NOT EXISTS "revokedBy" INTEGER;

-- ---------------------------------------------------------------------------------------------------------------
-- 2. Verify the table. "IF NOT EXISTS" only proves a column has that NAME, so every column is checked for its type,
--    its exact length and whether it allows NULL, against the intended schema above. Any difference stops the
--    migration; nothing is "tightened" or converted. The table must be an ordinary table whose primary key is
--    exactly the id column, and it must have no extra NOT NULL column without a default (an insert could not
--    satisfy it).
-- ---------------------------------------------------------------------------------------------------------------
DO $verify_columns$
DECLARE
  spec          record;
  actual        record;
  table_kind    "char";
  id_attnum     smallint;
  extra_columns text;
BEGIN
  SELECT c.relkind INTO table_kind FROM pg_class c WHERE c.oid = 'organization_entitlements'::regclass;
  IF table_kind IS DISTINCT FROM 'r' THEN
    RAISE EXCEPTION 'organization_entitlements is not an ordinary table. Nothing was changed.';
  END IF;

  FOR spec IN
    SELECT * FROM (VALUES
      ('id',             'uuid',                     NULL::integer, true),
      ('organizationId', 'uuid',                     NULL::integer, true),
      ('feature',        'character varying',        32,            true),
      ('status',         'character varying',        16,            true),
      ('grantedBy',      'integer',                  NULL::integer, false),
      ('grantedAt',      'timestamp with time zone', NULL::integer, false),
      ('revokedBy',      'integer',                  NULL::integer, false),
      ('revokedAt',      'timestamp with time zone', NULL::integer, false),
      ('notes',          'text',                     NULL::integer, false),
      ('createdAt',      'timestamp with time zone', NULL::integer, true),
      ('updatedAt',      'timestamp with time zone', NULL::integer, true)
    ) AS t(col, dtype, exact_len, must_be_not_null)
  LOOP
    SELECT c.data_type, c.character_maximum_length, c.is_nullable
      INTO actual
      FROM information_schema.columns c
     WHERE c.table_schema = current_schema()
       AND c.table_name = 'organization_entitlements'
       AND c.column_name = spec.col;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'organization_entitlements: required column "%" is missing. Nothing was changed. Fix the table by hand or contact the developer.', spec.col;
    END IF;

    IF actual.data_type <> spec.dtype THEN
      RAISE EXCEPTION 'organization_entitlements: column "%" has type "%" but "%" is required. Nothing was changed.', spec.col, actual.data_type, spec.dtype;
    END IF;

    -- Exact length, not "at least": the intended schema is VARCHAR(32) and VARCHAR(16). A longer or unbounded
    -- column is a different schema and is rejected.
    IF spec.exact_len IS NOT NULL AND actual.character_maximum_length IS DISTINCT FROM spec.exact_len THEN
      RAISE EXCEPTION 'organization_entitlements: column "%" has length % but exactly % is required. Nothing was changed.', spec.col, coalesce(actual.character_maximum_length::text, 'unbounded'), spec.exact_len;
    END IF;

    IF (actual.is_nullable = 'NO') <> spec.must_be_not_null THEN
      RAISE EXCEPTION 'organization_entitlements: column "%" %. Nothing was changed.', spec.col,
        CASE WHEN spec.must_be_not_null THEN 'must be NOT NULL but allows NULL' ELSE 'must allow NULL but is NOT NULL' END;
    END IF;
  END LOOP;

  -- Any column outside the intended eleven that is NOT NULL without a default would make every insert fail.
  SELECT string_agg(c.column_name::text, ', ') INTO extra_columns
    FROM information_schema.columns c
   WHERE c.table_schema = current_schema()
     AND c.table_name = 'organization_entitlements'
     AND c.is_nullable = 'NO'
     AND c.column_default IS NULL
     AND c.column_name NOT IN ('id', 'organizationId', 'feature', 'status', 'createdAt', 'updatedAt');
  IF extra_columns IS NOT NULL THEN
    RAISE EXCEPTION 'organization_entitlements: unexpected NOT NULL column(s) without a default: %. Nothing was changed.', extra_columns;
  END IF;

  -- The primary key must be exactly the id column.
  SELECT a.attnum INTO id_attnum
    FROM pg_attribute a
   WHERE a.attrelid = 'organization_entitlements'::regclass AND a.attname = 'id' AND NOT a.attisdropped;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
     WHERE c.conrelid = 'organization_entitlements'::regclass
       AND c.contype = 'p'
       AND c.conkey = ARRAY[id_attnum]
  ) THEN
    RAISE EXCEPTION 'organization_entitlements: the primary key is missing or is not exactly the "id" column. Nothing was changed.';
  END IF;
END
$verify_columns$;

-- ---------------------------------------------------------------------------------------------------------------
-- 3. Defaults. Sequelize generates ids and timestamps in application code, so a table it created has no database
--    defaults, and plain SQL inserts (including the grandfathering below) would fail. Setting a default changes
--    no existing row. It is safe to repeat.
-- ---------------------------------------------------------------------------------------------------------------
ALTER TABLE "organization_entitlements" ALTER COLUMN "id"        SET DEFAULT gen_random_uuid();
ALTER TABLE "organization_entitlements" ALTER COLUMN "status"    SET DEFAULT 'ENABLED';
ALTER TABLE "organization_entitlements" ALTER COLUMN "createdAt" SET DEFAULT NOW();
ALTER TABLE "organization_entitlements" ALTER COLUMN "updatedAt" SET DEFAULT NOW();

-- ---------------------------------------------------------------------------------------------------------------
-- 4. Status CHECK.
--    a. Existing rows are validated first, so a bad value gives a clear error.
--    b. If the constraint is absent it is added.
--    c. Whether it was just added or already existed, it is then verified strictly: it must be a CHECK constraint,
--       validated (not NOT VALID), on the status column alone, and its definition must be IDENTICAL to the intended
--       CHECK ("status" IN ('ENABLED', 'DISABLED')). To compare definitions without parsing text, a session-local
--       probe table is given the intended constraint and PostgreSQL's own rendering of both is compared. Any other
--       definition (a different list, a different order, extra conditions) is rejected, because this migration
--       cannot prove it allows exactly ENABLED and DISABLED.
-- ---------------------------------------------------------------------------------------------------------------
CREATE TEMP TABLE IF NOT EXISTS "organization_entitlements_check_probe" (
  "status" VARCHAR(16) NOT NULL,
  CONSTRAINT "organization_entitlements_check_probe_check" CHECK ("status" IN ('ENABLED', 'DISABLED'))
);

DO $status_check$
DECLARE
  bad_rows       bigint;
  status_attnum  smallint;
  existing       record;
  expected_def   text;
BEGIN
  SELECT count(*) INTO bad_rows
    FROM "organization_entitlements"
   WHERE "status" NOT IN ('ENABLED', 'DISABLED');
  IF bad_rows > 0 THEN
    RAISE EXCEPTION 'organization_entitlements: % row(s) have a status other than ENABLED or DISABLED. Nothing was changed.', bad_rows;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
     WHERE c.conrelid = 'organization_entitlements'::regclass
       AND c.conname = 'organization_entitlements_status_check'
  ) THEN
    ALTER TABLE "organization_entitlements"
      ADD CONSTRAINT "organization_entitlements_status_check" CHECK ("status" IN ('ENABLED', 'DISABLED'));
  END IF;

  SELECT a.attnum INTO status_attnum
    FROM pg_attribute a
   WHERE a.attrelid = 'organization_entitlements'::regclass AND a.attname = 'status' AND NOT a.attisdropped;

  SELECT c.contype, c.convalidated, c.conkey, pg_get_constraintdef(c.oid) AS def
    INTO existing
    FROM pg_constraint c
   WHERE c.conrelid = 'organization_entitlements'::regclass
     AND c.conname = 'organization_entitlements_status_check';

  SELECT pg_get_constraintdef(c.oid) INTO expected_def
    FROM pg_constraint c
   WHERE c.conrelid = 'pg_temp.organization_entitlements_check_probe'::regclass
     AND c.contype = 'c';

  IF existing.contype IS DISTINCT FROM 'c' THEN
    RAISE EXCEPTION 'organization_entitlements: constraint "organization_entitlements_status_check" is not a CHECK constraint. Nothing was changed.';
  END IF;
  IF NOT existing.convalidated THEN
    RAISE EXCEPTION 'organization_entitlements: constraint "organization_entitlements_status_check" is NOT VALID (not enforced on existing rows). Nothing was changed.';
  END IF;
  IF existing.conkey IS DISTINCT FROM ARRAY[status_attnum] THEN
    RAISE EXCEPTION 'organization_entitlements: constraint "organization_entitlements_status_check" does not apply to the status column alone. Nothing was changed.';
  END IF;
  IF existing.def IS DISTINCT FROM expected_def THEN
    RAISE EXCEPTION 'organization_entitlements: constraint "organization_entitlements_status_check" has an unexpected definition. Found: %. Expected: %. Nothing was changed.', existing.def, expected_def;
  END IF;
END
$status_check$;

-- ---------------------------------------------------------------------------------------------------------------
-- 5. Indexes. Duplicates are checked first (a unique index cannot be built over them). "CREATE INDEX IF NOT EXISTS"
--    would silently keep a same-named index that is wrong, so each index is then verified from the catalog:
--      - the access method is btree;
--      - it is valid, ready and live (not left half-built by an interrupted build);
--      - exactly two key columns, in the stated order, and no INCLUDE columns;
--      - no WHERE clause (not partial) and no expression keys;
--      - the expected uniqueness, and for the unique index, not deferrable;
--      - default sort options, the default operator class and the column's own collation for every key.
--    That is what PostgreSQL needs to infer the unique index for ON CONFLICT ("organizationId", "feature") used by
--    the grandfathering step below. Key columns are read with the catalog's zero-based indkey[n], indclass[n],
--    indcollation[n] and indoption[n] subscripts, which need no array casts.
-- ---------------------------------------------------------------------------------------------------------------
DO $duplicates$
DECLARE
  duplicate_pairs bigint;
BEGIN
  SELECT count(*) INTO duplicate_pairs FROM (
    SELECT 1 FROM "organization_entitlements" GROUP BY "organizationId", "feature" HAVING count(*) > 1
  ) d;
  IF duplicate_pairs > 0 THEN
    RAISE EXCEPTION 'organization_entitlements: % organization/feature pair(s) appear more than once, so the unique index cannot be built. Nothing was changed.', duplicate_pairs;
  END IF;
END
$duplicates$;

CREATE UNIQUE INDEX IF NOT EXISTS "organization_entitlements_org_feature_unique"
  ON "organization_entitlements" ("organizationId", "feature");

CREATE INDEX IF NOT EXISTS "organization_entitlements_feature_status_index"
  ON "organization_entitlements" ("feature", "status");

DO $verify_indexes$
DECLARE
  spec      record;
  ix        record;
  problems  text;
BEGIN
  FOR spec IN
    SELECT * FROM (VALUES
      ('organization_entitlements_org_feature_unique',   'organizationId', 'feature', true),
      ('organization_entitlements_feature_status_index', 'feature',        'status',  false)
    ) AS t(index_name, col1, col2, expect_unique)
  LOOP
    SELECT i.indisunique,
           i.indisvalid,
           i.indisready,
           i.indislive,
           i.indimmediate,
           i.indnkeyatts,
           i.indnatts,
           (i.indpred IS NOT NULL)   AS is_partial,
           (i.indexprs IS NOT NULL)  AS has_expressions,
           a0.attname::text          AS key1,
           a1.attname::text          AS key2,
           i.indoption[0]            AS option1,
           i.indoption[1]            AS option2,
           (oc0.opcdefault AND oc1.opcdefault) AS default_opclasses,
           (i.indcollation[0] = a0.attcollation AND i.indcollation[1] = a1.attcollation) AS collations_match,
           am.amname::text           AS method
      INTO ix
      FROM pg_index i
      JOIN pg_class ic ON ic.oid = i.indexrelid
      JOIN pg_am am ON am.oid = ic.relam
      LEFT JOIN pg_attribute a0 ON a0.attrelid = i.indrelid AND a0.attnum = i.indkey[0]
      LEFT JOIN pg_attribute a1 ON a1.attrelid = i.indrelid AND a1.attnum = i.indkey[1]
      LEFT JOIN pg_opclass oc0 ON oc0.oid = i.indclass[0]
      LEFT JOIN pg_opclass oc1 ON oc1.oid = i.indclass[1]
     WHERE i.indrelid = 'organization_entitlements'::regclass
       AND ic.relname = spec.index_name;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'organization_entitlements: index "%" is missing, or that name belongs to an index on another table. Nothing was changed.', spec.index_name;
    END IF;

    problems := '';
    IF ix.method <> 'btree' THEN
      problems := problems || ' access method is ' || ix.method || ' (btree is required);';
    END IF;
    IF NOT (ix.indisvalid AND ix.indisready AND ix.indislive) THEN
      problems := problems || ' the index is not valid, ready and live;';
    END IF;
    IF ix.indnkeyatts <> 2 OR ix.indnatts <> 2 THEN
      problems := problems || ' it must have exactly 2 key columns and no INCLUDE columns;';
    END IF;
    IF ix.is_partial THEN
      problems := problems || ' it is a partial index (has a WHERE clause);';
    END IF;
    IF ix.has_expressions THEN
      problems := problems || ' it uses an expression key;';
    END IF;
    IF ix.key1 IS DISTINCT FROM spec.col1 OR ix.key2 IS DISTINCT FROM spec.col2 THEN
      problems := problems || ' key columns are (' || coalesce(ix.key1, '?') || ', ' || coalesce(ix.key2, '?')
                  || ') but must be (' || spec.col1 || ', ' || spec.col2 || ') in that order;';
    END IF;
    IF ix.indisunique <> spec.expect_unique THEN
      problems := problems || ' unique is ' || ix.indisunique::text || ' but must be ' || spec.expect_unique::text || ';';
    END IF;
    IF spec.expect_unique AND NOT ix.indimmediate THEN
      problems := problems || ' the unique index is deferrable;';
    END IF;
    IF ix.option1 IS DISTINCT FROM 0 OR ix.option2 IS DISTINCT FROM 0 THEN
      problems := problems || ' it has non-default sort options;';
    END IF;
    IF NOT coalesce(ix.default_opclasses, false) THEN
      problems := problems || ' it uses a non-default operator class;';
    END IF;
    IF NOT coalesce(ix.collations_match, false) THEN
      problems := problems || ' a key collation differs from the column collation;';
    END IF;

    IF problems <> '' THEN
      RAISE EXCEPTION 'organization_entitlements: index "%" is not usable:%. Nothing was changed.', spec.index_name, problems;
    END IF;
  END LOOP;
END
$verify_indexes$;

-- ---------------------------------------------------------------------------------------------------------------
-- 6. Foreign key. The ONLY foreign key accepted is one that maps organization_entitlements."organizationId" to
--    organization_settings."id" (the exact columns, not merely the same tables) and is validated, non-deferrable,
--    ON DELETE RESTRICT, ON UPDATE NO ACTION and MATCH SIMPLE. An exact mapping that differs in any of these (for
--    example CASCADE, or NOT VALID) stops the migration, because CASCADE would silently delete licence rows. A
--    restrictive foreign key on some other column or table is NOT treated as equivalent; it is ignored and the
--    correct one is added. Orphan rows are reported before the constraint is added.
--    In addition, ANY foreign key on this table, to any parent and on any column, whose delete rule is CASCADE,
--    SET NULL or SET DEFAULT stops the migration, because deleting a parent row would then silently delete or blank
--    licence rows. This check runs before the foreign key is added. If it stops the run, the transaction rolls back,
--    including the defaults and indexes added earlier.
-- ---------------------------------------------------------------------------------------------------------------
DO $foreign_key$
DECLARE
  ent_org_attnum  smallint;
  set_id_attnum   smallint;
  set_id_type     text;
  risky_fks       text;
  fk              record;
  exact_count     integer := 0;
  orphans         bigint;
BEGIN
  SELECT string_agg(c.conname::text, ', ') INTO risky_fks
    FROM pg_constraint c
   WHERE c.conrelid = 'organization_entitlements'::regclass
     AND c.contype = 'f'
     AND c.confdeltype IN ('c', 'n', 'd');
  IF risky_fks IS NOT NULL THEN
    RAISE EXCEPTION 'organization_entitlements: foreign key(s) with a CASCADE, SET NULL or SET DEFAULT delete rule found: %. Nothing was changed.', risky_fks;
  END IF;

  SELECT a.attnum INTO ent_org_attnum
    FROM pg_attribute a
   WHERE a.attrelid = 'organization_entitlements'::regclass AND a.attname = 'organizationId' AND NOT a.attisdropped;
  SELECT a.attnum INTO set_id_attnum
    FROM pg_attribute a
   WHERE a.attrelid = 'organization_settings'::regclass AND a.attname = 'id' AND NOT a.attisdropped;
  SELECT c.data_type INTO set_id_type
    FROM information_schema.columns c
   WHERE c.table_schema = current_schema() AND c.table_name = 'organization_settings' AND c.column_name = 'id';

  IF ent_org_attnum IS NULL OR set_id_attnum IS NULL OR set_id_type IS DISTINCT FROM 'uuid' THEN
    RAISE EXCEPTION 'organization_settings."id" must exist and be of type uuid to be referenced. Nothing was changed.';
  END IF;

  FOR fk IN
    SELECT c.conname, c.confdeltype, c.confupdtype, c.confmatchtype, c.convalidated, c.condeferrable
      FROM pg_constraint c
     WHERE c.conrelid = 'organization_entitlements'::regclass
       AND c.contype = 'f'
       AND c.confrelid = 'organization_settings'::regclass
       AND c.conkey = ARRAY[ent_org_attnum]
       AND c.confkey = ARRAY[set_id_attnum]
  LOOP
    exact_count := exact_count + 1;
    IF fk.confdeltype <> 'r' OR fk.confupdtype <> 'a' OR fk.confmatchtype <> 's'
       OR NOT fk.convalidated OR fk.condeferrable THEN
      RAISE EXCEPTION 'organization_entitlements: foreign key "%" (organizationId -> organization_settings.id) must be validated, non-deferrable, ON DELETE RESTRICT, ON UPDATE NO ACTION, MATCH SIMPLE. Nothing was changed.', fk.conname;
    END IF;
  END LOOP;

  IF exact_count = 0 THEN
    IF EXISTS (
      SELECT 1 FROM pg_constraint c
       WHERE c.conrelid = 'organization_entitlements'::regclass
         AND c.conname = 'organization_entitlements_organization_fk'
    ) THEN
      RAISE EXCEPTION 'organization_entitlements: a constraint named "organization_entitlements_organization_fk" exists but is not the expected foreign key from organizationId to organization_settings.id. Nothing was changed.';
    END IF;

    SELECT count(*) INTO orphans
      FROM "organization_entitlements" e
     WHERE NOT EXISTS (SELECT 1 FROM "organization_settings" o WHERE o."id" = e."organizationId");
    IF orphans > 0 THEN
      RAISE EXCEPTION 'organization_entitlements: % row(s) point to an organization that does not exist, so the foreign key cannot be added. Nothing was changed.', orphans;
    END IF;

    ALTER TABLE "organization_entitlements"
      ADD CONSTRAINT "organization_entitlements_organization_fk"
      FOREIGN KEY ("organizationId") REFERENCES "organization_settings" ("id") ON DELETE RESTRICT;
  END IF;
END
$foreign_key$;

-- ---------------------------------------------------------------------------------------------------------------
-- 7. Marker table: one row per one-time data step that has completed. Its existence is the durable "done" flag.
--    It is created here and never by Sequelize, so it must be exactly what this migration creates: two columns,
--    name VARCHAR(64) NOT NULL as the primary key, and completedAt TIMESTAMPTZ NOT NULL defaulting to now().
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "organization_entitlement_markers" (
  "name"        VARCHAR(64) PRIMARY KEY,
  "completedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

DO $verify_markers$
DECLARE
  table_kind   "char";
  column_total integer;
  name_col     record;
  done_col     record;
  name_attnum  smallint;
BEGIN
  SELECT c.relkind INTO table_kind FROM pg_class c WHERE c.oid = 'organization_entitlement_markers'::regclass;
  IF table_kind IS DISTINCT FROM 'r' THEN
    RAISE EXCEPTION 'organization_entitlement_markers is not an ordinary table. Nothing was changed.';
  END IF;

  SELECT count(*) INTO column_total
    FROM information_schema.columns c
   WHERE c.table_schema = current_schema() AND c.table_name = 'organization_entitlement_markers';
  IF column_total <> 2 THEN
    RAISE EXCEPTION 'organization_entitlement_markers has % columns but exactly 2 ("name" and "completedAt") are required. Nothing was changed.', column_total;
  END IF;

  SELECT c.data_type, c.character_maximum_length, c.is_nullable
    INTO name_col
    FROM information_schema.columns c
   WHERE c.table_schema = current_schema() AND c.table_name = 'organization_entitlement_markers' AND c.column_name = 'name';
  IF NOT FOUND
     OR name_col.data_type <> 'character varying'
     OR name_col.character_maximum_length IS DISTINCT FROM 64
     OR name_col.is_nullable <> 'NO' THEN
    RAISE EXCEPTION 'organization_entitlement_markers."name" must be VARCHAR(64) NOT NULL. Nothing was changed.';
  END IF;

  SELECT c.data_type, c.is_nullable, c.column_default
    INTO done_col
    FROM information_schema.columns c
   WHERE c.table_schema = current_schema() AND c.table_name = 'organization_entitlement_markers' AND c.column_name = 'completedAt';
  IF NOT FOUND
     OR done_col.data_type <> 'timestamp with time zone'
     OR done_col.is_nullable <> 'NO'
     OR done_col.column_default IS NULL
     OR done_col.column_default NOT IN ('now()', 'CURRENT_TIMESTAMP') THEN
    RAISE EXCEPTION 'organization_entitlement_markers."completedAt" must be TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(). Nothing was changed.';
  END IF;

  SELECT a.attnum INTO name_attnum
    FROM pg_attribute a
   WHERE a.attrelid = 'organization_entitlement_markers'::regclass AND a.attname = 'name' AND NOT a.attisdropped;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
     WHERE c.conrelid = 'organization_entitlement_markers'::regclass
       AND c.contype = 'p'
       AND c.conkey = ARRAY[name_attnum]
  ) THEN
    RAISE EXCEPTION 'organization_entitlement_markers: the primary key must be exactly the "name" column. Nothing was changed.';
  END IF;
END
$verify_markers$;

-- Serialises concurrent runs. SHARE ROW EXCLUSIVE conflicts with itself, so a second run waits here until
-- this transaction commits, then sees the marker and does nothing.
LOCK TABLE "organization_entitlement_markers" IN SHARE ROW EXCLUSIVE MODE;

-- ---------------------------------------------------------------------------------------------------------------
-- 8. One-time grandfathering. The marker and the grants are written in the same transaction, so either both exist
--    afterwards or neither does. After the marker exists this block does nothing, so a revoked (DISABLED)
--    organization is never turned back on by a rerun.
--
--    The platform organization is excluded by name. Because "NULL <> 'Flowtrium Platform'" is NULL (not true), an
--    organization whose companyName is NULL would be silently skipped by that test: it would get no entitlement row
--    and would be treated as Core-only. The model declares companyName NOT NULL, but the database may differ, so the
--    block first refuses to run if any organization has a NULL name. The licensing policy itself is unchanged.
-- ---------------------------------------------------------------------------------------------------------------
DO $grandfather$
DECLARE
  null_names   bigint;
  without_row  bigint;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "organization_entitlement_markers" WHERE "name" = 'workzen_grandfather_v1'
  ) THEN
    SELECT count(*) INTO null_names FROM "organization_settings" WHERE "companyName" IS NULL;
    IF null_names > 0 THEN
      RAISE EXCEPTION 'Grandfathering stopped: % organization(s) have a NULL companyName, so they cannot be told apart from the platform organization. Set their names, then rerun. Nothing was changed.', null_names;
    END IF;

    -- Every organization except the internal platform organization, whether or not it has a WorkZen connection.
    -- The name matches PLATFORM_ORG_NAME in src/bootstrap/index.ts.
    -- ON CONFLICT DO NOTHING never overwrites an existing ENABLED or DISABLED row. The unique index verified above
    -- (non-partial, no expressions, key columns exactly organizationId, feature) is what it infers.
    INSERT INTO "organization_entitlements" ("organizationId", "feature", "status", "grantedBy", "grantedAt", "notes")
    SELECT o."id", 'WORKZEN', 'ENABLED', NULL, NOW(), 'Granted by migration for backward compatibility'
    FROM "organization_settings" o
    WHERE o."companyName" <> 'Flowtrium Platform'
    ON CONFLICT ("organizationId", "feature") DO NOTHING;

    -- Prove it worked before the marker is written: every eligible organization must now have a WORKZEN row.
    SELECT count(*) INTO without_row
      FROM "organization_settings" o
     WHERE o."companyName" <> 'Flowtrium Platform'
       AND NOT EXISTS (
         SELECT 1 FROM "organization_entitlements" e
          WHERE e."organizationId" = o."id" AND e."feature" = 'WORKZEN'
       );
    IF without_row > 0 THEN
      RAISE EXCEPTION 'Grandfathering left % organization(s) without a WORKZEN row. Nothing was changed.', without_row;
    END IF;

    INSERT INTO "organization_entitlement_markers" ("name") VALUES ('workzen_grandfather_v1');
  END IF;
END
$grandfather$;

COMMIT;

-- Organizations created after this migration get no row, so they start as Core-only.

-- DOWN (commented out; removes only this feature's data, never organizations, connections or attendance)
-- BEGIN;
-- DROP TABLE IF EXISTS "organization_entitlement_markers";
-- DROP TABLE IF EXISTS "organization_entitlements";
-- COMMIT;
