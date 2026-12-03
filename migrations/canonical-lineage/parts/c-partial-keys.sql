-- Part C: partial unique keys on task_integrations. They need the columns from part B. Resumable, as part A.
\set ON_ERROR_STOP on
WITH want(name, cols, pred, normal) AS (VALUES
  ('task_integrations_canonical_reference_key', ARRAY['parentTaskId','canonicalDeliverableId'],
   '"referenceKind" = ''CANONICAL'' AND "withdrawnAt" IS NULL', 'referenceKind=''CANONICAL''ANDwithdrawnAtISNULL'),
  ('task_integrations_legacy_source_key', ARRAY['parentTaskId','sourceVersionId'],
   '"referenceKind" IS DISTINCT FROM ''CANONICAL''', 'referenceKindISDISTINCTFROM''CANONICAL''')
),
plan AS (
  SELECT w.*, i.indexrelid IS NOT NULL AS named, i.indisvalid AS valid,
         COALESCE(i.indisunique AND i.indrelid = 'public.task_integrations'::regclass
           AND (SELECT array_agg(a.attname::text COLLATE "C" ORDER BY a.attname::text COLLATE "C")
                  FROM pg_attribute a WHERE a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey))
             = (SELECT array_agg(x COLLATE "C" ORDER BY x COLLATE "C") FROM unnest(w.cols) x)
           AND regexp_replace(pg_get_expr(i.indpred, i.indrelid), '[()"[:space:]]|::text|::character varying', '', 'g') = w.normal,
           false) AS ok
    FROM want w
    LEFT JOIN pg_class c ON c.relname = w.name AND c.relnamespace = 'public'::regnamespace
    LEFT JOIN pg_index i ON i.indexrelid = c.oid
)
SELECT CASE
         WHEN named AND NOT ok THEN format('DO $stop$ BEGIN RAISE EXCEPTION %L; END $stop$',
           'index ' || name || ' exists with an incompatible definition; resolve it manually')
         WHEN named AND NOT valid THEN format('DO $stop$ BEGIN RAISE EXCEPTION %L; END $stop$',
           'index ' || name || ' is invalid (an earlier build failed); run DROP INDEX CONCURRENTLY ' || name || ' and rerun this part')
         WHEN NOT named THEN format('CREATE UNIQUE INDEX CONCURRENTLY %I ON public.task_integrations (%s) WHERE %s',
           name, (SELECT string_agg(quote_ident(x), ', ') FROM unnest(cols) x), pred)
       END,
       CASE WHEN NOT named THEN format('COMMENT ON INDEX public.%I IS %L', name, 'flowtrium:canonical-lineage') END
  FROM plan
 ORDER BY (named AND NOT (ok AND valid)) DESC, name
\gexec
