-- Why a login role must not be the application's role; no rows when it may be. Reads only the catalogs.
-- The including file sets the function's name: pg_temp.* for a check that leaves nothing behind, public.* in the migration.
CREATE FUNCTION :role_problems (p_role name) RETURNS SETOF text
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE r pg_roles%ROWTYPE; found_here text;
BEGIN
  SELECT * INTO r FROM pg_roles WHERE rolname = p_role;
  IF NOT FOUND THEN RETURN NEXT format('role %s does not exist', p_role); RETURN; END IF;
  -- Every privilege check is true for a superuser, so nothing else would be informative.
  IF r.rolsuper THEN RETURN NEXT format('%s is a superuser', p_role); RETURN; END IF;
  IF NOT r.rolcanlogin THEN RETURN NEXT format('%s cannot log in', p_role); END IF;
  IF r.rolcreaterole THEN RETURN NEXT format('%s may create roles', p_role); END IF;
  IF r.rolcreatedb THEN RETURN NEXT format('%s may create databases', p_role); END IF;
  IF r.rolreplication THEN RETURN NEXT format('%s may replicate', p_role); END IF;
  IF r.rolbypassrls THEN RETURN NEXT format('%s bypasses row security', p_role); END IF;

  -- Any membership is refused, inherited or not: SET ROLE would use it.
  RETURN QUERY
    WITH RECURSIVE m(roleid) AS (
      SELECT a.roleid FROM pg_auth_members a WHERE a.member = r.oid
      UNION SELECT a.roleid FROM pg_auth_members a JOIN m ON a.member = m.roleid)
    SELECT format('%s is a member of %s', p_role, g.rolname) FROM m JOIN pg_roles g ON g.oid = m.roleid;

  SELECT string_agg(o, ', ') INTO found_here FROM (
    SELECT pg_describe_object(d.classid, d.objid, d.objsubid) AS o FROM pg_shdepend d
     WHERE d.refclassid = 'pg_authid'::regclass AND d.refobjid = r.oid AND d.deptype = 'o'
       AND d.dbid IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))
     ORDER BY 1 LIMIT 5) x;
  IF found_here IS NOT NULL THEN RETURN NEXT format('%s owns %s', p_role, found_here); END IF;

  IF has_database_privilege(r.oid, current_database(), 'CREATE') THEN
    RETURN NEXT format('%s may create schemas in this database', p_role);
  END IF;
  SELECT string_agg(n.nspname, ', ') INTO found_here FROM pg_namespace n
   WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND has_schema_privilege(r.oid, n.oid, 'CREATE');
  IF found_here IS NOT NULL THEN RETURN NEXT format('%s may create objects in schema %s', p_role, found_here); END IF;

  SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO found_here FROM pg_class c
   WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
     AND (has_table_privilege(r.oid, c.oid, 'TRUNCATE, TRIGGER')
       OR has_any_column_privilege(r.oid, c.oid, 'REFERENCES'));
  IF found_here IS NOT NULL THEN RETURN NEXT format('%s may truncate, reference or add triggers to %s', p_role, found_here); END IF;
  IF current_setting('server_version_num')::int >= 170000 THEN
    SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO found_here FROM pg_class c
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND has_table_privilege(r.oid, c.oid, 'MAINTAIN');
    IF found_here IS NOT NULL THEN RETURN NEXT format('%s may maintain (and so lock) %s', p_role, found_here); END IF;
  END IF;
  -- Default privileges would open every future table without a review.
  SELECT string_agg(DISTINCT pg_get_userbyid(d.defaclrole), ', ') INTO found_here FROM pg_default_acl d, aclexplode(d.defaclacl) a
   WHERE d.defaclobjtype IN ('r', 'S') AND a.grantee IN (r.oid, 0);
  IF found_here IS NOT NULL THEN RETURN NEXT format('%s receives default privileges on future tables or sequences of %s', p_role, found_here); END IF;
  SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO found_here FROM pg_class c
   WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm')
     AND (has_table_privilege(r.oid, c.oid, 'DELETE WITH GRANT OPTION, TRUNCATE WITH GRANT OPTION, TRIGGER WITH GRANT OPTION')
       OR has_any_column_privilege(r.oid, c.oid,
            'SELECT WITH GRANT OPTION, INSERT WITH GRANT OPTION, UPDATE WITH GRANT OPTION, REFERENCES WITH GRANT OPTION'));
  IF found_here IS NOT NULL THEN RETURN NEXT format('%s may pass on its rights on %s', p_role, found_here); END IF;

  -- History is never erased, and approvals, operators, quarantine and lineage links are never written, by the application.
  SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO found_here FROM pg_class c
   WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
     AND c.relname IN ('lineage_operators','lineage_reconciliation_approvals','task_integration_quarantine','design_lineage_links',
                       'design_review_decisions','design_revision_rounds','task_assignment_events')
     AND (has_table_privilege(r.oid, c.oid, 'DELETE, TRUNCATE')
       OR (c.relname IN ('lineage_operators','lineage_reconciliation_approvals','task_integration_quarantine','design_lineage_links')
           AND has_any_column_privilege(r.oid, c.oid, 'INSERT, UPDATE')));
  IF found_here IS NOT NULL THEN RETURN NEXT format('%s can write or erase %s', p_role, found_here); END IF;

  -- supersede_design_decision() is the one privileged function meant for the application; its own rules protect the history.
  SELECT string_agg(p.proname, ', ' ORDER BY p.proname) INTO found_here FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND p.prosecdef
     AND p.oid IS DISTINCT FROM to_regprocedure('public.supersede_design_decision(uuid,uuid,text,text,integer,timestamptz)')
     AND has_function_privilege(r.oid, p.oid, 'EXECUTE');
  IF found_here IS NOT NULL THEN RETURN NEXT format('%s can execute the privileged functions %s', p_role, found_here); END IF;

  IF current_setting('server_version_num')::int >= 150000 THEN
    IF has_parameter_privilege(r.oid, 'session_replication_role', 'SET') THEN
      RETURN NEXT format('%s may switch off triggers (session_replication_role)', p_role);
    END IF;
  END IF;
END $$;
