-- Part B: columns, tables, rules and restricted functions. One transaction; nothing remains if it fails.
-- Run as the database administrator. The new tables and functions are owned by that administrator, NOT by the
-- application's role, and no privilege on them is granted here. That ownership is what the approval boundary
-- rests on (see 05-verify-boundary.sql).
-- Every CHECK over nullable columns ends in IS TRUE: a CHECK accepts UNKNOWN otherwise.
--
-- STARTUP COMPATIBILITY. The models' foreign keys are cyclic, so the backend's plain sequelize.sync() runs every model with
-- alter: true at every start. On each registered model's table that retypes ordinary columns, DROPS every column the model
-- does not declare, and drops and re-creates every foreign key that reaches the referenced table's id. Therefore:
--   * triggers on those tables name no columns (no UPDATE OF, no WHEN): PostgreSQL refuses to retype such a column;
--   * the two rules on tasks are constraint triggers, not composite foreign keys, which every start would drop;
--   * lineage_guard_schema makes the database refuse to lose any object of this migration.
-- Consequence: a backend that still synchronises the schema at startup keeps RUNNING here but cannot START here. First deploy the
-- backend that validates the schema instead (src/config/schema-startup.ts), and move it to a restricted role (migrations/database-role).
-- That backend needs no knowledge of the new columns, and it refuses to start here with an administrator's login.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_temp;
LOCK TABLE projects, tasks, task_deliverables, task_deliverable_versions, task_integrations IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE spec record; n bigint;
BEGIN
  IF current_setting('server_version_num')::int < 130000 THEN
    RAISE EXCEPTION 'preflight: PostgreSQL 13 or later is required';
  END IF;
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'preflight: run this as the database administrator (the schema guard needs a superuser)';
  END IF;
  SELECT COUNT(*) INTO n FROM pg_roles WHERE rolname IN ('lineage_migration_operator', 'lineage_purge_operator');
  IF n <> 2 THEN RAISE EXCEPTION 'preflight: run 00-roles.sql first'; END IF;
  SELECT COUNT(*) INTO n
    FROM unnest(ARRAY['design_review_decisions','design_revision_rounds','task_assignment_events','design_lineage_links',
                      'task_integration_quarantine','lineage_reconciliation_approvals','lineage_operators']) t
   WHERE to_regclass('public.' || t) IS NOT NULL;
  IF n > 0 THEN RAISE EXCEPTION 'preflight: % lineage tables already exist; this part was already applied', n; END IF;
  PERFORM 1 FROM information_schema.columns
   WHERE table_schema = 'public'
     AND ((table_name = 'tasks' AND column_name IN ('deletedAt','deletedBy'))
       OR (table_name = 'task_integrations' AND column_name IN ('referenceKind','canonicalDeliverableId','withdrawnAt','withdrawnBy')));
  IF FOUND THEN RAISE EXCEPTION 'preflight: a migration column already exists'; END IF;
  FOR spec IN SELECT * FROM (VALUES
    ('tasks', 'id', 'uuid'), ('tasks', 'organizationId', 'uuid'), ('tasks', 'projectId', 'uuid'), ('tasks', 'parentTaskId', 'uuid'),
    ('projects', 'id', 'uuid'), ('projects', 'organizationId', 'uuid'),
    ('task_deliverables', 'id', 'uuid'), ('task_deliverables', 'organizationId', 'uuid'), ('task_deliverables', 'taskId', 'uuid'),
    ('task_deliverable_versions', 'id', 'uuid'), ('task_deliverable_versions', 'organizationId', 'uuid'),
    ('task_deliverable_versions', 'deliverableId', 'uuid'), ('task_deliverable_versions', 'versionNumber', 'integer'),
    ('task_integrations', 'id', 'uuid'), ('task_integrations', 'organizationId', 'uuid'), ('task_integrations', 'parentTaskId', 'uuid'),
    ('task_integrations', 'subtaskId', 'uuid'), ('task_integrations', 'sourceVersionId', 'uuid'),
    ('task_integrations', 'deliverableId', 'uuid'), ('users', 'id', 'integer')) AS v(tbl, col, typ)
  LOOP
    PERFORM 1 FROM information_schema.columns c
     WHERE c.table_schema = 'public' AND c.table_name = spec.tbl AND c.column_name = spec.col AND c.data_type = spec.typ;
    IF NOT FOUND THEN RAISE EXCEPTION 'preflight: %.% is not %', spec.tbl, spec.col, spec.typ; END IF;
  END LOOP;
  SELECT COUNT(*) INTO n FROM tasks c JOIN tasks p ON p.id = c."parentTaskId"
   WHERE p."projectId" <> c."projectId" OR p."organizationId" <> c."organizationId";
  IF n > 0 THEN RAISE EXCEPTION 'preflight: % subtasks are in another project or tenant than their parent', n; END IF;
  SELECT COUNT(*) INTO n FROM tasks t LEFT JOIN projects p ON p.id = t."projectId" AND p."organizationId" = t."organizationId" WHERE p.id IS NULL;
  IF n > 0 THEN RAISE EXCEPTION 'preflight: % tasks are in a project of another tenant', n; END IF;
END $$;

-- ------------------------------------------------------------------ existing tables
ALTER TABLE tasks
  ADD COLUMN "deletedAt" TIMESTAMPTZ NULL,
  ADD COLUMN "deletedBy" INTEGER NULL,
  ADD CONSTRAINT tasks_deleted_shape CHECK (("deletedAt" IS NULL) = ("deletedBy" IS NULL));

-- A task is in its project's tenant, and a subtask in its parent's project and tenant. The semantics of a deferred foreign key:
-- checked at commit against the current rows, in both directions, holding the referenced row with the lock a foreign key takes.
-- (The unique keys on tasks and projects from part A make those columns key columns, so that lock conflicts with changing them.)
CREATE FUNCTION lineage_check_task_scope() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t tasks%ROWTYPE;
BEGIN
  IF TG_TABLE_NAME = 'projects' THEN
    IF NEW."organizationId" IS DISTINCT FROM OLD."organizationId"
       AND EXISTS (SELECT 1 FROM tasks x JOIN projects p ON p.id = x."projectId"
                    WHERE p.id = NEW.id AND x."organizationId" <> p."organizationId") THEN
      RAISE EXCEPTION 'project refused: it has tasks of another tenant' USING ERRCODE = 'foreign_key_violation';
    END IF;
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW."projectId", NEW."organizationId", NEW."parentTaskId")
                          IS NOT DISTINCT FROM (OLD."projectId", OLD."organizationId", OLD."parentTaskId") THEN
    RETURN NULL;
  END IF;
  SELECT * INTO t FROM tasks WHERE id = NEW.id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM 1 FROM projects p WHERE p.id = t."projectId" AND p."organizationId" = t."organizationId" FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'task refused: its project belongs to another tenant' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF t."parentTaskId" IS NOT NULL THEN
    PERFORM 1 FROM tasks p WHERE p.id = t."parentTaskId" AND p."projectId" = t."projectId"
                             AND p."organizationId" = t."organizationId" FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'task refused: its parent is in another project or tenant' USING ERRCODE = 'foreign_key_violation';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM tasks c WHERE c."parentTaskId" = t.id
               AND (c."projectId" <> t."projectId" OR c."organizationId" <> t."organizationId")) THEN
    RAISE EXCEPTION 'task refused: it has subtasks in another project or tenant' USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER lineage_check_task_scope AFTER INSERT OR UPDATE ON tasks
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION lineage_check_task_scope();
CREATE CONSTRAINT TRIGGER lineage_check_project_scope AFTER UPDATE ON projects
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION lineage_check_task_scope();

-- NULL referenceKind is a legacy copy: existing rows and every row the deployed backend writes.
--   legacy:    deliverableId = the copy on the parent;     sourceVersionId = the version that was copied
--   CANONICAL: deliverableId = the origin subtask's design; sourceVersionId = the version first approved for the
--              parent (provenance only; the reviewable version is always the latest submitted one)
ALTER TABLE task_integrations
  ADD COLUMN "referenceKind" VARCHAR(16) NULL,
  ADD COLUMN "canonicalDeliverableId" UUID NULL,
  ADD COLUMN "withdrawnAt" TIMESTAMPTZ NULL,
  ADD COLUMN "withdrawnBy" INTEGER NULL,
  ADD CONSTRAINT task_integrations_reference_shape CHECK ((CASE
    WHEN "referenceKind" IS NULL OR "referenceKind" = 'LEGACY_COPY' THEN "canonicalDeliverableId" IS NULL
    WHEN "referenceKind" = 'CANONICAL' THEN "canonicalDeliverableId" IS NOT NULL AND "canonicalDeliverableId" = "deliverableId"
    ELSE FALSE END) IS TRUE),
  ADD CONSTRAINT task_integrations_withdrawn_shape CHECK (("withdrawnAt" IS NULL) = ("withdrawnBy" IS NULL)),
  ADD CONSTRAINT task_integrations_canonical_design_fk FOREIGN KEY ("canonicalDeliverableId", "subtaskId", "organizationId")
    REFERENCES task_deliverables (id, "taskId", "organizationId") NOT VALID,
  ADD CONSTRAINT task_integrations_source_version_fk FOREIGN KEY ("sourceVersionId", "canonicalDeliverableId", "organizationId")
    REFERENCES task_deliverable_versions (id, "deliverableId", "organizationId") NOT VALID;

-- ------------------------------------------------------------------ operators and approvals
-- The reasons why a role must not be the application's role: used by the activation below and by the backend at startup.
\set role_problems public.lineage_application_role_problems
\ir ../../database-role/role-problems.sql

-- Binds a personal database login to the application user it belongs to. Only the administrator writes it.
CREATE TABLE lineage_operators (
  "loginRole"    TEXT PRIMARY KEY,
  "userId"       INTEGER NOT NULL,
  "registeredBy" TEXT NOT NULL DEFAULT session_user,
  "registeredAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "revokedAt"    TIMESTAMPTZ NULL
);

CREATE TABLE lineage_reconciliation_approvals (
  "approvalRef"     VARCHAR(64) PRIMARY KEY CHECK (length("approvalRef") >= 3),
  scope             VARCHAR(64) NOT NULL CHECK (scope IN ('CANONICAL_LINEAGE_RECONCILIATION_V1', 'LINEAGE_PURGE_V1')),
  fingerprint       CHAR(32) NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{32}$'),
  "issuedByLogin"   TEXT NOT NULL,
  "issuedByUserId"  INTEGER NOT NULL,
  "issuedAt"        TIMESTAMPTZ NOT NULL,
  "expiresAt"       TIMESTAMPTZ NOT NULL,
  "consumedByLogin" TEXT NULL,
  "consumedAt"      TIMESTAMPTZ NULL,
  "consumedFor"     TEXT NULL,
  CONSTRAINT lineage_approvals_expiry CHECK ("expiresAt" > "issuedAt"),
  CONSTRAINT lineage_approvals_consumed_shape CHECK (
    ("consumedAt" IS NULL) = ("consumedByLogin" IS NULL) AND ("consumedAt" IS NULL) = ("consumedFor" IS NULL))
);

-- ------------------------------------------------------------------ lineage
-- Verbatim copies of integration rows removed because everything they referenced is gone. No foreign keys.
CREATE TABLE task_integration_quarantine (
  id                UUID PRIMARY KEY,
  "organizationId"  UUID NOT NULL,
  "parentTaskId"    UUID NOT NULL,
  "subtaskId"       UUID NOT NULL,
  "sourceVersionId" UUID NOT NULL,
  "deliverableId"   UUID NOT NULL,
  "integratedBy"    INTEGER NOT NULL,
  "createdAt"       TIMESTAMPTZ NOT NULL,
  "updatedAt"       TIMESTAMPTZ NOT NULL,
  "originalRow"     JSONB NOT NULL,
  reason            VARCHAR(64) NOT NULL,
  "approvalRef"     VARCHAR(64) NOT NULL REFERENCES lineage_reconciliation_approvals ("approvalRef"),
  "quarantinedBy"   INTEGER NOT NULL,
  "quarantinedAt"   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE design_lineage_links (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organizationId"          UUID NOT NULL,
  "legacyIntegrationId"     UUID NOT NULL UNIQUE,
  "legacyCopyDeliverableId" UUID NOT NULL,
  "legacyCopyVersionId"     UUID NOT NULL,
  "originSubtaskId"         UUID NOT NULL,
  "parentTaskId"            UUID NOT NULL,
  "canonicalDeliverableId"  UUID NOT NULL,
  "canonicalIntegrationId"  UUID NULL,
  status                    VARCHAR(16) NOT NULL CHECK (status IN ('VERIFIED', 'ACTIVATED')),
  "approvalRef"             VARCHAR(64) NOT NULL REFERENCES lineage_reconciliation_approvals ("approvalRef"),
  evidence                  JSONB NOT NULL,
  "reviewedBy"              INTEGER NOT NULL,
  "reviewedAt"              TIMESTAMPTZ NOT NULL,
  "activatedAt"             TIMESTAMPTZ NULL,
  "createdAt"               TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt"               TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT design_lineage_links_canonical_key UNIQUE ("canonicalDeliverableId", "parentTaskId"),
  CONSTRAINT design_lineage_links_legacy_fk FOREIGN KEY ("legacyIntegrationId", "organizationId")
    REFERENCES task_integrations (id, "organizationId"),
  CONSTRAINT design_lineage_links_canonical_integration_fk FOREIGN KEY ("canonicalIntegrationId", "organizationId")
    REFERENCES task_integrations (id, "organizationId"),
  CONSTRAINT design_lineage_links_copy_fk FOREIGN KEY ("legacyCopyDeliverableId", "parentTaskId", "organizationId")
    REFERENCES task_deliverables (id, "taskId", "organizationId"),
  CONSTRAINT design_lineage_links_copy_version_fk FOREIGN KEY ("legacyCopyVersionId", "legacyCopyDeliverableId", "organizationId")
    REFERENCES task_deliverable_versions (id, "deliverableId", "organizationId"),
  CONSTRAINT design_lineage_links_origin_fk FOREIGN KEY ("originSubtaskId", "parentTaskId", "organizationId")
    REFERENCES tasks (id, "parentTaskId", "organizationId"),
  CONSTRAINT design_lineage_links_canonical_fk FOREIGN KEY ("canonicalDeliverableId", "originSubtaskId", "organizationId")
    REFERENCES task_deliverables (id, "taskId", "organizationId"),
  CONSTRAINT design_lineage_links_activation_shape CHECK (
    (status = 'ACTIVATED') = ("activatedAt" IS NOT NULL) AND (status = 'ACTIVATED') = ("canonicalIntegrationId" IS NOT NULL))
);

-- One current decision per version, review context (reviewTaskId) and stage. stageKey is validated by the
-- application's stage registry; the database checks only its format.
CREATE TABLE design_review_decisions (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organizationId"  UUID NOT NULL,
  "deliverableId"   UUID NOT NULL,
  "versionId"       UUID NOT NULL,
  "reviewTaskId"    UUID NOT NULL,
  "revisionRoundId" UUID NULL,
  "stageKey"        VARCHAR(32) NOT NULL CHECK ("stageKey" ~ '^[a-z][a-z0-9_]{1,31}$'),
  decision          VARCHAR(24) NOT NULL CHECK (decision IN ('APPROVED', 'CHANGES_REQUESTED', 'REJECTED')),
  "decisionComment" TEXT NULL,
  "decidedBy"       INTEGER NOT NULL,
  "decidedAt"       TIMESTAMPTZ NOT NULL,
  provenance        VARCHAR(32) NOT NULL DEFAULT 'LIVE',
  "legacyVersionId" UUID NULL,
  "supersededAt"    TIMESTAMPTZ NULL,
  "supersededById"  UUID NULL,
  "createdAt"       TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Foreign-key targets.
  CONSTRAINT design_review_decisions_slot_key UNIQUE (id, "versionId", "reviewTaskId", "stageKey"),
  CONSTRAINT design_review_decisions_version_key UNIQUE (id, "versionId", "deliverableId", "organizationId"),
  CONSTRAINT design_review_decisions_version_fk FOREIGN KEY ("versionId", "deliverableId", "organizationId")
    REFERENCES task_deliverable_versions (id, "deliverableId", "organizationId"),
  CONSTRAINT design_review_decisions_review_task_fk FOREIGN KEY ("reviewTaskId", "organizationId")
    REFERENCES tasks (id, "organizationId"),
  CONSTRAINT design_review_decisions_legacy_version_fk FOREIGN KEY ("legacyVersionId", "organizationId")
    REFERENCES task_deliverable_versions (id, "organizationId"),
  -- The replacement answers the same version, in the same context, at the same stage.
  CONSTRAINT design_review_decisions_supersede_fk FOREIGN KEY ("supersededById", "versionId", "reviewTaskId", "stageKey")
    REFERENCES design_review_decisions (id, "versionId", "reviewTaskId", "stageKey"),
  CONSTRAINT design_review_decisions_provenance_shape CHECK ((CASE provenance
    WHEN 'LIVE' THEN "legacyVersionId" IS NULL
    WHEN 'LEGACY_VERSION_FIELDS' THEN "legacyVersionId" IS NOT NULL AND "legacyVersionId" = "versionId"
    WHEN 'LEGACY_COPY_VERSION_FIELDS' THEN "legacyVersionId" IS NOT NULL AND "legacyVersionId" <> "versionId"
    ELSE FALSE END) IS TRUE),
  -- supersededAt is set just before the replacement is inserted (the current key forbids the other order).
  CONSTRAINT design_review_decisions_supersede_shape CHECK ("supersededById" IS NULL OR "supersededAt" IS NOT NULL)
);
CREATE UNIQUE INDEX design_review_decisions_current_key
  ON design_review_decisions ("versionId", "reviewTaskId", "stageKey") WHERE "supersededAt" IS NULL;

CREATE TABLE design_revision_rounds (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organizationId"     UUID NOT NULL,
  "deliverableId"      UUID NOT NULL,
  "originTaskId"       UUID NOT NULL,
  "roundNumber"        INTEGER NOT NULL CHECK ("roundNumber" >= 1),
  status               VARCHAR(16) NOT NULL,
  "answersVersionId"   UUID NOT NULL,
  "openedByDecisionId" UUID NOT NULL UNIQUE,
  "openedBy"           INTEGER NOT NULL,
  "openedAt"           TIMESTAMPTZ NOT NULL,
  "submittedVersionId" UUID NULL,
  "submittedBy"        INTEGER NULL,
  "submittedAt"        TIMESTAMPTZ NULL,
  "closedAt"           TIMESTAMPTZ NULL,
  provenance           VARCHAR(16) NOT NULL DEFAULT 'LIVE' CHECK (provenance IN ('LIVE', 'LEGACY_IMPORT')),
  "createdAt"          TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt"          TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Foreign-key targets.
  CONSTRAINT design_revision_rounds_origin_key UNIQUE (id, "originTaskId", "organizationId"),
  CONSTRAINT design_revision_rounds_submitted_key UNIQUE (id, "submittedVersionId"),
  CONSTRAINT design_revision_rounds_number_key UNIQUE ("deliverableId", "roundNumber"),
  CONSTRAINT design_revision_rounds_origin_fk FOREIGN KEY ("deliverableId", "originTaskId", "organizationId")
    REFERENCES task_deliverables (id, "taskId", "organizationId"),
  CONSTRAINT design_revision_rounds_opened_by_fk
    FOREIGN KEY ("openedByDecisionId", "answersVersionId", "deliverableId", "organizationId")
    REFERENCES design_review_decisions (id, "versionId", "deliverableId", "organizationId"),
  CONSTRAINT design_revision_rounds_submitted_fk FOREIGN KEY ("submittedVersionId", "deliverableId", "organizationId")
    REFERENCES task_deliverable_versions (id, "deliverableId", "organizationId"),
  CONSTRAINT design_revision_rounds_submitted_shape CHECK (
    ("submittedVersionId" IS NULL) = ("submittedAt" IS NULL) AND ("submittedVersionId" IS NULL) = ("submittedBy" IS NULL)),
  CONSTRAINT design_revision_rounds_status_shape CHECK ((CASE status
    WHEN 'OPEN' THEN "submittedVersionId" IS NULL AND "closedAt" IS NULL
    WHEN 'IN_REVIEW' THEN "submittedVersionId" IS NOT NULL AND "closedAt" IS NULL
    WHEN 'RESOLVED' THEN "submittedVersionId" IS NOT NULL AND "closedAt" IS NOT NULL
    WHEN 'SENT_BACK' THEN "submittedVersionId" IS NOT NULL AND "closedAt" IS NOT NULL
    WHEN 'WITHDRAWN' THEN "closedAt" IS NOT NULL
    ELSE FALSE END) IS TRUE)
);
CREATE UNIQUE INDEX design_revision_rounds_active_key
  ON design_revision_rounds ("deliverableId") WHERE status IN ('OPEN', 'IN_REVIEW');
CREATE INDEX design_revision_rounds_active_origin_idx
  ON design_revision_rounds ("originTaskId") WHERE status IN ('OPEN', 'IN_REVIEW');
-- A decision tied to a round judges the version submitted in that round.
ALTER TABLE design_review_decisions ADD CONSTRAINT design_review_decisions_round_fk
  FOREIGN KEY ("revisionRoundId", "versionId") REFERENCES design_revision_rounds (id, "submittedVersionId");

CREATE TABLE task_assignment_events (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organizationId"     UUID NOT NULL,
  "taskId"             UUID NOT NULL,
  "eventType"          VARCHAR(32) NOT NULL,
  "previousAssigneeId" INTEGER NULL,
  "newAssigneeId"      INTEGER NULL,
  "actorId"            INTEGER NOT NULL,
  "revisionRoundId"    UUID NULL,
  source               VARCHAR(16) NOT NULL CHECK (source IN ('LIVE', 'LOG_BACKFILL')),
  "occurredAt"         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT task_assignment_events_shape CHECK ((CASE "eventType"
    WHEN 'CREATED_WITH_ASSIGNEE' THEN "previousAssigneeId" IS NULL AND "newAssigneeId" IS NOT NULL AND "revisionRoundId" IS NULL
    WHEN 'REASSIGNED' THEN "newAssigneeId" IS NOT NULL AND "previousAssigneeId" IS DISTINCT FROM "newAssigneeId"
                           AND "revisionRoundId" IS NULL
    WHEN 'UNASSIGNED' THEN "previousAssigneeId" IS NOT NULL AND "newAssigneeId" IS NULL
    WHEN 'REVISION_REASSIGNED' THEN "newAssigneeId" IS NOT NULL AND "previousAssigneeId" IS DISTINCT FROM "newAssigneeId"
                                    AND "revisionRoundId" IS NOT NULL
    ELSE FALSE END) IS TRUE),
  CONSTRAINT task_assignment_events_task_fk FOREIGN KEY ("taskId", "organizationId") REFERENCES tasks (id, "organizationId"),
  CONSTRAINT task_assignment_events_round_fk FOREIGN KEY ("revisionRoundId", "taskId", "organizationId")
    REFERENCES design_revision_rounds (id, "originTaskId", "organizationId")
);
CREATE INDEX task_assignment_events_task_time_idx ON task_assignment_events ("taskId", "occurredAt");

-- ------------------------------------------------------------------ who is asking
-- Real membership of the session's own login. pg_has_role() is not used: it is true for every superuser.
CREATE FUNCTION lineage_session_is_member(p_role text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  WITH RECURSIVE m(roleid) AS (
    SELECT a.roleid FROM pg_auth_members a JOIN pg_roles r ON r.oid = a.member WHERE r.rolname = session_user
    UNION
    SELECT a.roleid FROM pg_auth_members a JOIN m ON a.member = m.roleid)
  SELECT EXISTS (SELECT 1 FROM m JOIN pg_roles r ON r.oid = m.roleid WHERE r.rolname = p_role)
$$;

-- Returns the application user behind the session, or refuses. A superuser login (for example the shared postgres
-- account) is refused because it does not identify a person.
CREATE FUNCTION lineage_require_operator(p_scope text) RETURNS integer
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE needed text; who integer;
BEGIN
  needed := CASE p_scope WHEN 'CANONICAL_LINEAGE_RECONCILIATION_V1' THEN 'lineage_migration_operator'
                         WHEN 'LINEAGE_PURGE_V1' THEN 'lineage_purge_operator' END;
  IF needed IS NULL THEN RAISE EXCEPTION 'operator refused: unknown scope'; END IF;
  IF (SELECT rolsuper FROM pg_roles WHERE rolname = session_user) THEN
    RAISE EXCEPTION 'operator refused: a superuser login does not identify an operator';
  END IF;
  IF NOT lineage_session_is_member(needed) THEN
    RAISE EXCEPTION 'operator refused: % is not a member of %', session_user, needed;
  END IF;
  SELECT o."userId" INTO who FROM lineage_operators o JOIN users u ON u.id = o."userId"
   WHERE o."loginRole" = session_user AND o."revokedAt" IS NULL AND u.status::text = 'ACTIVE';
  IF who IS NULL THEN RAISE EXCEPTION 'operator refused: % is not registered to an active user', session_user; END IF;
  RETURN who;
END $$;

-- The only way to create an approval. The issuer is the session itself, never a parameter.
CREATE FUNCTION issue_lineage_approval(p_ref text, p_scope text, p_fingerprint text, p_valid_for interval)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE who integer := lineage_require_operator(p_scope);
BEGIN
  IF p_valid_for IS NULL OR p_valid_for <= interval '0' OR p_valid_for > interval '72 hours' THEN
    RAISE EXCEPTION 'approval refused: validity must be between 0 and 72 hours';
  END IF;
  INSERT INTO lineage_reconciliation_approvals
    ("approvalRef", scope, fingerprint, "issuedByLogin", "issuedByUserId", "issuedAt", "expiresAt")
  VALUES (p_ref, p_scope, p_fingerprint, session_user, who, now(), now() + p_valid_for);
END $$;

-- The activation is refused unless the approval boundary is real: exactly one restricted role writes the workflow, and nobody but it
-- and registered operators is connected to this database. A backend that still connects as postgres is caught by the second rule.
-- It only looks: no session is ended, and sessions of other databases do not matter. Business writes are stopped separately, by the
-- locks of lineage_freeze_writes(), which the reconciliation takes before this check and keeps until it commits.
CREATE FUNCTION lineage_require_application_boundary() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE apps name[]; operators name[]; found_here text;
BEGIN
  -- Operators are an explicit, separate authority: they intentionally have column writes and privileged helpers.
  -- Membership alone is insufficient; registration must still belong to an active application user.
  SELECT array_agg(r.rolname) INTO operators FROM pg_roles r
    JOIN lineage_operators o ON o."loginRole" = r.rolname::text AND o."revokedAt" IS NULL
    JOIN users u ON u.id = o."userId" AND u.status::text = 'ACTIVE'
   WHERE r.rolcanlogin AND NOT r.rolsuper
     AND (pg_has_role(r.oid, 'lineage_migration_operator', 'MEMBER') OR pg_has_role(r.oid, 'lineage_purge_operator', 'MEMBER'));

  -- Enumerate LOGIN identities, but test every execution role they can use. NOLOGIN roles may supply inherited rights,
  -- and NOINHERIT does not prevent SET ROLE. pg_has_role(..., 'SET') respects SET FALSE, unlike a membership-only walk.
  -- has_any_column_privilege includes inherited and PUBLIC rights, including column-only INSERT and UPDATE.
  WITH execution_roles AS (
    SELECT login.rolname AS login_name, acting.oid AS acting_oid
      FROM pg_roles login CROSS JOIN pg_roles acting
     WHERE login.rolcanlogin AND NOT login.rolsuper
       AND (operators IS NULL OR login.rolname <> ALL (operators))
       AND (login.oid = acting.oid OR pg_has_role(login.oid, acting.oid,
            CASE WHEN current_setting('server_version_num')::int >= 160000 THEN 'SET' ELSE 'MEMBER' END))
            -- Before PostgreSQL 16, every membership allowed SET ROLE; SET FALSE did not exist.
  )
  SELECT array_agg(DISTINCT e.login_name ORDER BY e.login_name) INTO apps FROM execution_roles e
   WHERE EXISTS (
     SELECT 1 FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
       AND c.relname IN ('tasks','task_deliverables','task_deliverable_versions','task_integrations',
                        'design_review_decisions','design_revision_rounds','task_assignment_events','design_lineage_links',
                        'lineage_operators','lineage_reconciliation_approvals','task_integration_quarantine')
       AND (has_any_column_privilege(e.acting_oid, c.oid, 'INSERT, UPDATE')
         OR has_table_privilege(e.acting_oid, c.oid, 'DELETE, TRUNCATE')
         OR pg_has_role(e.acting_oid, c.relowner, 'USAGE')) -- owners can restore privileges they revoked from themselves
   ) OR EXISTS (
     -- Arbitrary SECURITY DEFINER bodies cannot be proven read-only from their ACL. Fail closed on callable user-defined
     -- privileged functions instead of overlooking an indirect writer. Registered operators above are the only exception.
     SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE p.prosecdef AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
        AND has_schema_privilege(e.acting_oid, n.oid, 'USAGE') AND has_function_privilege(e.acting_oid, p.oid, 'EXECUTE')
   );
  IF cardinality(apps) > 1 THEN
    RAISE EXCEPTION 'activation refused: several logins can write the workflow (%); only the application may', array_to_string(apps, ', ');
  END IF;
  IF apps IS NULL OR NOT has_table_privilege(apps[1], 'public.tasks', 'INSERT') THEN
    RAISE EXCEPTION 'activation refused: no restricted application role can write tasks';
  END IF;
  SELECT string_agg(p, '; ') INTO found_here FROM unnest(apps) a CROSS JOIN LATERAL lineage_application_role_problems(a) p;
  IF found_here IS NOT NULL THEN RAISE EXCEPTION 'activation refused: %', found_here; END IF;
  FOR attempt IN 1..10 LOOP -- a session that is just ending may still be listed
    PERFORM pg_stat_clear_snapshot();
    SELECT string_agg(DISTINCT s.usename::text, ', ') INTO found_here FROM pg_stat_activity s
     WHERE s.datname = current_database() AND s.pid <> pg_backend_pid() AND s.usename IS NOT NULL AND s.usename <> ALL (apps)
       AND (operators IS NULL OR s.usename <> ALL (operators));
    EXIT WHEN found_here IS NULL;
    PERFORM pg_sleep(0.2);
  END LOOP;
  IF found_here IS NOT NULL THEN
    RAISE EXCEPTION 'activation refused: sessions of % are connected; the application may still use an administrator login', found_here;
  END IF;
END $$;

-- The only way to use an approval: once, inside the caller's transaction. If that rolls back, so does the use.
-- Returns the application user who executes the work.
CREATE FUNCTION consume_lineage_approval(p_ref text, p_scope text, p_fingerprint text, p_for text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE who integer := lineage_require_operator(p_scope); a lineage_reconciliation_approvals%ROWTYPE;
BEGIN
  SELECT * INTO a FROM lineage_reconciliation_approvals WHERE "approvalRef" = p_ref FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'approval refused: no such approval'; END IF;
  IF a."consumedAt" IS NOT NULL THEN RAISE EXCEPTION 'approval refused: already consumed'; END IF;
  IF a."expiresAt" <= clock_timestamp() THEN RAISE EXCEPTION 'approval refused: expired'; END IF;
  IF a.scope IS DISTINCT FROM p_scope THEN RAISE EXCEPTION 'approval refused: scope does not match'; END IF;
  IF a.fingerprint::text IS DISTINCT FROM p_fingerprint THEN
    RAISE EXCEPTION 'approval refused: reviewed fingerprint does not match';
  END IF;
  IF p_scope = 'CANONICAL_LINEAGE_RECONCILIATION_V1' THEN PERFORM lineage_require_application_boundary(); END IF;
  UPDATE lineage_reconciliation_approvals
     SET "consumedByLogin" = session_user, "consumedAt" = now(), "consumedFor" = p_for WHERE "approvalRef" = p_ref;
  RETURN who;
END $$;

-- ------------------------------------------------------------------ history rules
CREATE FUNCTION lineage_protect_history() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE before_row jsonb; after_row jsonb;
BEGIN
  -- Purge: only inside lineage_purge_organization(), and only for a real purge operator.
  IF TG_OP <> 'TRUNCATE' AND current_setting('flowtrium.lineage_purge', true) = 'on'
     AND lineage_session_is_member('lineage_purge_operator') THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN RAISE EXCEPTION '% on % refused: history is kept', TG_OP, TG_TABLE_NAME; END IF;

  before_row := to_jsonb(OLD);
  after_row := to_jsonb(NEW);
  IF TG_TABLE_NAME = 'design_review_decisions' THEN
    -- Supersession in two steps: mark the old decision, insert the new one, link them. Content never changes.
    IF before_row - ARRAY['supersededAt','supersededById'] = after_row - ARRAY['supersededAt','supersededById']
       AND ((OLD."supersededAt" IS NULL AND NEW."supersededAt" IS NOT NULL AND NEW."supersededById" IS NULL)
         OR (OLD."supersededAt" = NEW."supersededAt" AND OLD."supersededById" IS NULL AND NEW."supersededById" IS NOT NULL)) THEN
      RETURN NEW;
    END IF;
  ELSIF TG_TABLE_NAME = 'lineage_reconciliation_approvals' THEN
    IF OLD."consumedAt" IS NULL AND NEW."consumedAt" IS NOT NULL
       AND before_row - ARRAY['consumedAt','consumedByLogin','consumedFor']
         = after_row - ARRAY['consumedAt','consumedByLogin','consumedFor'] THEN
      RETURN NEW;
    END IF;
  ELSIF TG_TABLE_NAME = 'design_revision_rounds' THEN
    IF before_row - ARRAY['status','submittedVersionId','submittedBy','submittedAt','closedAt','updatedAt']
       = after_row - ARRAY['status','submittedVersionId','submittedBy','submittedAt','closedAt','updatedAt']
       AND ((OLD.status = 'OPEN' AND NEW.status IN ('IN_REVIEW', 'WITHDRAWN'))
         OR (OLD.status = 'IN_REVIEW' AND NEW.status IN ('RESOLVED', 'SENT_BACK', 'WITHDRAWN')
             AND NEW."submittedVersionId" = OLD."submittedVersionId" AND NEW."submittedBy" = OLD."submittedBy"
             AND NEW."submittedAt" = OLD."submittedAt")) THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'UPDATE on % refused: history is not rewritten', TG_TABLE_NAME;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['design_review_decisions','design_revision_rounds','task_assignment_events','design_lineage_links',
                           'task_integration_quarantine','lineage_reconciliation_approvals'] LOOP
    EXECUTE format('CREATE TRIGGER lineage_protect_rows BEFORE UPDATE OR DELETE ON %I
                    FOR EACH ROW EXECUTE FUNCTION lineage_protect_history()', t);
    EXECUTE format('CREATE TRIGGER lineage_protect_table BEFORE TRUNCATE ON %I
                    FOR EACH STATEMENT EXECUTE FUNCTION lineage_protect_history()', t);
  END LOOP;
END $$;

-- A decision judges a submitted version, in the origin subtask's context or in that of a parent that currently
-- references the design. An imported copy decision must come from a legacy copy of exactly this version.
CREATE FUNCTION lineage_check_decision() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM task_deliverable_versions v WHERE v.id = NEW."versionId" AND v."submittedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'decision refused: the version was never submitted';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM task_deliverables d WHERE d.id = NEW."deliverableId" AND d."taskId" = NEW."reviewTaskId")
     AND NOT EXISTS (SELECT 1 FROM task_integrations i
                      WHERE i."parentTaskId" = NEW."reviewTaskId" AND i."canonicalDeliverableId" = NEW."deliverableId"
                        AND i."referenceKind" = 'CANONICAL' AND i."withdrawnAt" IS NULL) THEN
    RAISE EXCEPTION 'decision refused: the review task has no current claim on this design';
  END IF;
  IF NEW.provenance = 'LEGACY_COPY_VERSION_FIELDS' AND NOT EXISTS (
       SELECT 1 FROM task_deliverable_versions cv
         JOIN task_integrations i ON i."deliverableId" = cv."deliverableId" AND i."referenceKind" IS DISTINCT FROM 'CANONICAL'
        WHERE cv.id = NEW."legacyVersionId" AND i."sourceVersionId" = NEW."versionId" AND i."parentTaskId" = NEW."reviewTaskId") THEN
    RAISE EXCEPTION 'decision refused: the legacy version is not a copy of this version in this context';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER lineage_check_decision BEFORE INSERT ON design_review_decisions
  FOR EACH ROW EXECUTE FUNCTION lineage_check_decision();

-- A round is opened by a rejection or change request, and answered by a newer, submitted version.
CREATE FUNCTION lineage_check_round() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NOT EXISTS (
       SELECT 1 FROM design_review_decisions d
        WHERE d.id = NEW."openedByDecisionId" AND d.decision IN ('CHANGES_REQUESTED', 'REJECTED')) THEN
    RAISE EXCEPTION 'round refused: only a rejection or a change request opens a round';
  END IF;
  IF NEW."submittedVersionId" IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM task_deliverable_versions s JOIN task_deliverable_versions a ON a.id = NEW."answersVersionId"
        WHERE s.id = NEW."submittedVersionId" AND s."submittedAt" IS NOT NULL AND s."versionNumber" > a."versionNumber") THEN
    RAISE EXCEPTION 'round refused: the answer must be a submitted version newer than the one sent back';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER lineage_check_round BEFORE INSERT OR UPDATE ON design_revision_rounds
  FOR EACH ROW EXECUTE FUNCTION lineage_check_round();

-- New legacy copies (the deployed backend still writes them) must be a design of the parent they name.
CREATE FUNCTION lineage_check_legacy_copy() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW."deliverableId", NEW."parentTaskId", NEW."organizationId", NEW."referenceKind")
                          IS NOT DISTINCT FROM (OLD."deliverableId", OLD."parentTaskId", OLD."organizationId", OLD."referenceKind") THEN
    RETURN NEW;
  END IF;
  IF NEW."referenceKind" IS DISTINCT FROM 'CANONICAL' AND NOT EXISTS (
       SELECT 1 FROM task_deliverables d WHERE d.id = NEW."deliverableId" AND d."taskId" = NEW."parentTaskId"
                                           AND d."organizationId" = NEW."organizationId") THEN
    RAISE EXCEPTION 'integration refused: the copy is not a design of the named parent';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER lineage_check_legacy_copy BEFORE INSERT OR UPDATE ON task_integrations
  FOR EACH ROW EXECUTE FUNCTION lineage_check_legacy_copy();

-- ------------------------------------------------------------------ restricted operations
-- Replaces a decision without rewriting it. Who may do so is the application's decision; nobody can execute this
-- until the backend phase grants it to the application's role.
CREATE FUNCTION supersede_design_decision(p_old uuid, p_new uuid, p_decision text, p_comment text, p_by integer, p_at timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE o design_review_decisions%ROWTYPE;
BEGIN
  SELECT * INTO o FROM design_review_decisions WHERE id = p_old FOR UPDATE;
  IF NOT FOUND OR o."supersededAt" IS NOT NULL THEN RAISE EXCEPTION 'supersession refused: not a current decision'; END IF;
  UPDATE design_review_decisions SET "supersededAt" = now() WHERE id = p_old;
  INSERT INTO design_review_decisions (id, "organizationId", "deliverableId", "versionId", "reviewTaskId", "revisionRoundId",
                                       "stageKey", decision, "decisionComment", "decidedBy", "decidedAt")
  VALUES (p_new, o."organizationId", o."deliverableId", o."versionId", o."reviewTaskId", o."revisionRoundId",
          o."stageKey", p_decision, p_comment, p_by, p_at);
  UPDATE design_review_decisions SET "supersededById" = p_new WHERE id = p_old;
END $$;

-- The reconciliation helpers below run with the administrator's rights so that the operator needs no ownership and no
-- read access to unrelated tables. They return counts or a hash, never row content.
CREATE FUNCTION lineage_manifest_fingerprint(p_integrations uuid[], p_tasks uuid[], p_links uuid[], p_designs uuid[])
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp SET timezone = 'UTC' SET datestyle = 'ISO, YMD' AS $$
  SELECT md5(concat_ws(E'\n',
    (SELECT string_agg(to_jsonb(x)::text, E'\n' ORDER BY x.id) FROM task_integrations x WHERE x.id = ANY (p_integrations)),
    (SELECT string_agg(to_jsonb(x)::text, E'\n' ORDER BY x.id) FROM tasks x WHERE x.id = ANY (p_tasks)),
    (SELECT string_agg(to_jsonb(x)::text, E'\n' ORDER BY x.id) FROM design_revision_subtasks x WHERE x.id = ANY (p_links)),
    (SELECT string_agg(to_jsonb(x)::text, E'\n' ORDER BY x.id) FROM task_deliverables x WHERE x.id = ANY (p_designs)),
    (SELECT string_agg(to_jsonb(x)::text, E'\n' ORDER BY x.id) FROM task_deliverable_versions x WHERE x."deliverableId" = ANY (p_designs))))
$$;

-- Where, across the whole schema, any of these ids is mentioned: uuid, json, array and text columns.
CREATE FUNCTION lineage_reference_counts(p_ids uuid[]) RETURNS TABLE (o_table text, o_column text, o_rows bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c record; patterns text[];
BEGIN
  SELECT array_agg('%' || x::text || '%') INTO patterns FROM unnest(p_ids) x;
  FOR c IN SELECT ic.table_name::text AS t, ic.column_name::text AS n, ic.data_type::text AS k
             FROM information_schema.columns ic
             JOIN information_schema.tables it USING (table_schema, table_name)
            WHERE ic.table_schema = 'public' AND it.table_type = 'BASE TABLE' AND ic.column_name <> 'id'
              AND ic.data_type IN ('uuid', 'json', 'jsonb', 'text', 'character varying', 'character', 'ARRAY')
            ORDER BY 1, 2 LOOP
    IF c.k = 'uuid' THEN
      EXECUTE format('SELECT COUNT(*) FROM public.%I WHERE %I = ANY ($1)', c.t, c.n) INTO o_rows USING p_ids;
    ELSE
      EXECUTE format('SELECT COUNT(*) FROM public.%I WHERE %I::text LIKE ANY ($1)', c.t, c.n) INTO o_rows USING patterns;
    END IF;
    IF o_rows > 0 THEN o_table := c.t; o_column := c.n; RETURN NEXT; END IF;
  END LOOP;
END $$;

-- Stops every writer in the schema until the transaction ends. Reads continue. Fixed order, so two callers cannot deadlock.
CREATE FUNCTION lineage_freeze_writes() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t record;
BEGIN
  PERFORM lineage_require_operator('CANONICAL_LINEAGE_RECONCILIATION_V1');
  FOR t IN SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
            ORDER BY c.relname COLLATE "C" LOOP
    EXECUTE format('LOCK TABLE public.%I IN SHARE ROW EXCLUSIVE MODE', t.relname);
  END LOOP;
END $$;

-- Adds the three keys that close the gap which created the dangling rows. Fails while any dangling row remains.
CREATE FUNCTION lineage_enforce_integration_keys() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM lineage_require_operator('CANONICAL_LINEAGE_RECONCILIATION_V1');
  ALTER TABLE task_integrations
    ADD CONSTRAINT task_integrations_parent_fk FOREIGN KEY ("parentTaskId", "organizationId")
      REFERENCES tasks (id, "organizationId"),
    ADD CONSTRAINT task_integrations_subtask_fk FOREIGN KEY ("subtaskId", "parentTaskId", "organizationId")
      REFERENCES tasks (id, "parentTaskId", "organizationId"),
    ADD CONSTRAINT task_integrations_design_fk FOREIGN KEY ("deliverableId", "organizationId")
      REFERENCES task_deliverables (id, "organizationId");
END $$;

-- Permanent erasure of one organisation's lineage, before the existing organisation purge. The approval's fingerprint
-- is md5(organisation id). Approval records themselves are kept: they hold no business content.
CREATE FUNCTION lineage_purge_organization(p_org uuid, p_ref text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM consume_lineage_approval(p_ref, 'LINEAGE_PURGE_V1', md5(p_org::text), p_org::text);
  PERFORM set_config('flowtrium.lineage_purge', 'on', true);
  DELETE FROM task_assignment_events WHERE "organizationId" = p_org;
  DELETE FROM design_lineage_links WHERE "organizationId" = p_org;
  UPDATE design_review_decisions SET "revisionRoundId" = NULL WHERE "organizationId" = p_org;
  DELETE FROM design_revision_rounds WHERE "organizationId" = p_org;
  DELETE FROM design_review_decisions WHERE "organizationId" = p_org;
  DELETE FROM task_integration_quarantine WHERE "organizationId" = p_org;
  DELETE FROM task_integrations WHERE "organizationId" = p_org;
  PERFORM set_config('flowtrium.lineage_purge', 'off', true);
END $$;

REVOKE ALL ON lineage_operators, lineage_reconciliation_approvals, task_integration_quarantine, design_lineage_links,
  design_review_decisions, design_revision_rounds, task_assignment_events FROM PUBLIC;
REVOKE ALL ON FUNCTION lineage_require_operator(text), issue_lineage_approval(text, text, text, interval),
  consume_lineage_approval(text, text, text, text), supersede_design_decision(uuid, uuid, text, text, integer, timestamptz),
  lineage_manifest_fingerprint(uuid[], uuid[], uuid[], uuid[]), lineage_reference_counts(uuid[]), lineage_freeze_writes(),
  lineage_enforce_integration_keys(), lineage_purge_organization(uuid, text), lineage_require_application_boundary(),
  lineage_check_task_scope(), lineage_check_legacy_copy(), lineage_check_decision(), lineage_check_round(), lineage_protect_history()
  FROM PUBLIC;

-- ------------------------------------------------------------------ schema guard
-- Refuses, for every role, any statement that would drop a column, constraint, trigger or table of this migration. The statement
-- is rolled back whole, so nothing is lost. Objects that PostgreSQL rebuilds itself while retyping a column are not drops.
-- 03-rollback-structure.sql removes this guard first; that is the only intended way around it.
CREATE FUNCTION lineage_guard_schema() RETURNS event_trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE o record; tbl text; part text;
BEGIN
  FOR o IN SELECT * FROM pg_event_trigger_dropped_objects() WHERE address_names[1] = 'public' LOOP
    tbl := o.address_names[2];
    part := o.address_names[3];
    IF (o.object_type = 'table' AND tbl IN ('lineage_operators','lineage_reconciliation_approvals','task_integration_quarantine',
          'design_lineage_links','design_review_decisions','design_revision_rounds','task_assignment_events'))
       OR (o.object_type = 'table column' AND (tbl, part) IN (('tasks','deletedAt'), ('tasks','deletedBy'),
          ('task_integrations','referenceKind'), ('task_integrations','canonicalDeliverableId'),
          ('task_integrations','withdrawnAt'), ('task_integrations','withdrawnBy')))
       OR (o.object_type = 'table constraint' AND ((tbl = 'tasks' AND part = 'tasks_deleted_shape')
          OR (tbl = 'task_integrations' AND part IN ('task_integrations_reference_shape','task_integrations_withdrawn_shape',
              'task_integrations_canonical_design_fk','task_integrations_source_version_fk','task_integrations_parent_fk',
              'task_integrations_subtask_fk','task_integrations_design_fk'))
          OR part LIKE 'design\_review\_%' OR part LIKE 'design\_revision\_rounds\_%' OR part LIKE 'design\_lineage\_%'
          OR part LIKE 'task\_assignment\_events\_%' OR part LIKE 'lineage\_%'))
       OR (o.object_type = 'trigger' AND part LIKE 'lineage\_%') THEN
      RAISE EXCEPTION 'schema guard: refused to drop % %; this backend is older than the database schema', o.object_type, o.object_identity
        USING HINT = 'Start the backend with DB_SCHEMA_MODE=validate. See migrations/canonical-lineage/parts/b-structure.sql.';
    END IF;
  END LOOP;
END $$;
CREATE EVENT TRIGGER lineage_guard_schema ON sql_drop EXECUTE FUNCTION lineage_guard_schema();

COMMIT;
