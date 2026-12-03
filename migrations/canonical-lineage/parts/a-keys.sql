-- Part A: unique keys that the composite foreign keys point at. Resumable.
--   correct key present (any name) -> nothing      missing              -> CREATE ... CONCURRENTLY
--   invalid index with our name    -> stops        other shape, our name -> stops
-- Nothing is ever dropped here. Indexes created here are marked with a comment, so that the rollback
-- removes only what this migration created.
\set ON_ERROR_STOP on
WITH want(name, tbl, cols, uniq) AS (VALUES
  ('tasks_id_organization_key',                     'tasks',                     ARRAY['id','organizationId'],                 true),
  ('tasks_id_project_organization_key',             'tasks',                     ARRAY['id','projectId','organizationId'],     true),
  ('tasks_id_parent_organization_key',              'tasks',                     ARRAY['id','parentTaskId','organizationId'],  true),
  ('projects_id_organization_key',                  'projects',                  ARRAY['id','organizationId'],                 true),
  ('task_deliverables_id_organization_key',         'task_deliverables',         ARRAY['id','organizationId'],                 true),
  ('task_deliverables_id_task_organization_key',    'task_deliverables',         ARRAY['id','taskId','organizationId'],        true),
  ('task_deliverable_versions_id_organization_key', 'task_deliverable_versions', ARRAY['id','organizationId'],                 true),
  ('task_deliverable_versions_scope_key',           'task_deliverable_versions', ARRAY['id','deliverableId','organizationId'], true),
  ('task_integrations_id_organization_key',         'task_integrations',         ARRAY['id','organizationId'],                 true),
  ('task_integrations_organization_design_idx',     'task_integrations',         ARRAY['organizationId','deliverableId'],      false)
),
have AS (
  SELECT t.relname::text AS tbl, c.relname::text AS name, i.indisunique AS uniq, i.indisvalid AS valid,
         (i.indpred IS NULL AND i.indexprs IS NULL AND i.indnkeyatts = i.indnatts) AS plain,
         (SELECT array_agg(a.attname::text COLLATE "C" ORDER BY a.attname::text COLLATE "C")
            FROM pg_attribute a WHERE a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)) AS cols
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_class t ON t.oid = i.indrelid
   WHERE t.relnamespace = 'public'::regnamespace
),
plan AS (
  SELECT w.*, n.name IS NOT NULL AS named, n.valid AS named_valid,
         COALESCE(n.tbl = w.tbl AND n.uniq = w.uniq AND n.plain
           AND n.cols = (SELECT array_agg(x COLLATE "C" ORDER BY x COLLATE "C") FROM unnest(w.cols) x), false) AS named_ok,
         EXISTS (SELECT 1 FROM have h WHERE h.tbl = w.tbl AND h.valid AND h.plain AND (h.uniq OR NOT w.uniq)
           AND h.cols = (SELECT array_agg(x COLLATE "C" ORDER BY x COLLATE "C") FROM unnest(w.cols) x)) AS satisfied
    FROM want w LEFT JOIN have n ON n.name = w.name
)
SELECT CASE
         WHEN named AND NOT named_ok THEN format('DO $stop$ BEGIN RAISE EXCEPTION %L; END $stop$',
           'index ' || name || ' exists with an incompatible definition; resolve it manually')
         WHEN named AND NOT named_valid THEN format('DO $stop$ BEGIN RAISE EXCEPTION %L; END $stop$',
           'index ' || name || ' is invalid (an earlier build failed); run DROP INDEX CONCURRENTLY ' || name || ' and rerun this part')
         WHEN NOT satisfied THEN format('CREATE %sINDEX CONCURRENTLY %I ON public.%I (%s)',
           CASE WHEN uniq THEN 'UNIQUE ' ELSE '' END, name, tbl, (SELECT string_agg(quote_ident(x), ', ') FROM unnest(cols) x))
       END,
       CASE WHEN NOT named AND NOT satisfied THEN format('COMMENT ON INDEX public.%I IS %L', name, 'flowtrium:canonical-lineage') END
  FROM plan
 ORDER BY (named AND NOT (named_ok AND named_valid)) DESC, name
\gexec
