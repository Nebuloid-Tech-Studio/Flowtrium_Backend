-- Reconciles and activates the one surviving legacy lineage. One transaction: all of it, or nothing.
--
-- Before running: the new backend and frontend are live; application writes are stopped; 05-verify-boundary.sql passes;
-- and an operator has read the manifest fingerprint (06-manifest-fingerprint.sql) and issued an approval for it:
--   SELECT issue_lineage_approval('<reference>', 'CANONICAL_LINEAGE_RECONCILIATION_V1', '<fingerprint>', interval '4 hours');
-- Run as the operator's own login, never as postgres:
--   psql -X -v ON_ERROR_STOP=1 -U <login> -d <database> -v approval_ref='<reference>' -v manifest_fingerprint='<fingerprint>' -f 02-reconcile.sql
--
-- Decision, submission and round times are the original business times. createdAt, reviewedAt, activatedAt, deletedAt and the
-- activity rows carry the execution time. No assignee, deadline, progress, design, version, comment or file is changed.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '10min';
SELECT set_config('flowtrium.approval_ref', :'approval_ref', true) AS approval_ref,
       set_config('flowtrium.manifest_fingerprint', :'manifest_fingerprint', true) AS manifest_fingerprint;
SELECT lineage_freeze_writes();

DO $$
DECLARE
  -- Identities verified in production on 2026-12-02 and 2026-12-03.
  c_org       CONSTANT uuid := '0e18cd48-27d9-459a-9c1b-6197c5b6b9c1';
  c_project   CONSTANT uuid := 'e720d2e8-8eca-4227-9bff-accd61899ddf';
  c_parent    CONSTANT uuid := '612a892f-83d9-4476-a137-8b9591abe3fb';
  c_origin    CONSTANT uuid := 'eb3e1fb8-958d-48b3-b16b-c9d796afc427';
  c_design    CONSTANT uuid := '931c8ae0-fd65-4f4a-bd6f-a21a17dc951a';
  c_version   CONSTANT uuid := 'b4dce13f-4f88-4826-9dcf-118842314d42';
  c_copy      CONSTANT uuid := '72fb13b2-4efc-40c8-a1f2-02c2db2696ae';
  c_copy_v    CONSTANT uuid := '01d0325a-815f-4607-90cf-9feba73935c1';
  c_legacy    CONSTANT uuid := 'c21bf3a3-d504-4f40-a760-dbeb0cda7b8f';
  c_revision  CONSTANT uuid := '3a41c545-a59b-4a79-ae4d-071e5d5ef27c';
  c_sub_a     CONSTANT uuid := '28e1c80b-7c0e-412c-ba2e-98afa6ec8758';
  c_sub_b     CONSTANT uuid := '52d4284c-40ea-47e4-a423-dc36cc32820a';
  c_link_a    CONSTANT uuid := 'ddbf086e-0d96-4dd2-8efa-8170d3b17919';
  c_link_b    CONSTANT uuid := '320c0ab9-2264-4563-b2d7-f26d9f4e0cb4';
  c_dangling  CONSTANT uuid[] := ARRAY['a39c0eb5-798a-4980-8ea9-223f4e440e62','4936b19c-eb1b-4fbe-8bad-b5e2ec1520a9',
    '33ca7abd-1ca1-4b60-b3f4-301cd69719df','76eea5c1-cc40-41a1-82e6-a6f2a42b53d2','91f82342-4b59-4e7c-8d7a-115998b4b18f']::uuid[];
  -- Every mention of the two subtasks and their two links that was reviewed, with its exact row count.
  c_expected  CONSTANT jsonb := '{"design_revision_subtasks.subtaskId": 2, "notifications.taskId": 1, "task_activity_logs.details": 2,
                                  "task_activity_logs.taskId": 2, "task_members.taskId": 2}';
  in_ref      text := NULLIF(current_setting('flowtrium.approval_ref', true), '');
  in_print    text := NULLIF(current_setting('flowtrium.manifest_fingerprint', true), '');
  operator_id integer;
  link_id     uuid := gen_random_uuid();
  canon_id    uuid := gen_random_uuid();
  manager_id  uuid := gen_random_uuid();
  owner_id    uuid := gen_random_uuid();
  round_id    uuid := gen_random_uuid();
  actual      jsonb;
  n bigint; m bigint;
BEGIN
  -- 1. The reviewed rows are unchanged (every column), and the approval is for exactly that state.
  IF in_print IS DISTINCT FROM lineage_manifest_fingerprint(c_dangling || c_legacy, ARRAY[c_parent, c_origin, c_sub_a, c_sub_b],
                                                            ARRAY[c_link_a, c_link_b], ARRAY[c_design, c_copy]) THEN
    RAISE EXCEPTION 'reconcile refused: a reviewed row has changed (fingerprint differs)';
  END IF;
  operator_id := consume_lineage_approval(in_ref, 'CANONICAL_LINEAGE_RECONCILIATION_V1', in_print, link_id::text);

  -- 2. Integrations: exactly the six known rows; the five are missing ALL FOUR of their referenced rows.
  SELECT COUNT(*), COUNT(*) FILTER (WHERE i.id = ANY (c_dangling) AND i."organizationId" = c_org AND i."referenceKind" IS NULL
           AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = i."parentTaskId")
           AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = i."subtaskId")
           AND NOT EXISTS (SELECT 1 FROM task_deliverables d WHERE d.id = i."deliverableId")
           AND NOT EXISTS (SELECT 1 FROM task_deliverable_versions v WHERE v.id = i."sourceVersionId"))
    INTO n, m FROM task_integrations i;
  IF n <> 6 OR m <> 5 THEN RAISE EXCEPTION 'reconcile refused: % integrations, % fully dangling; expected 6 and 5', n, m; END IF;
  PERFORM 1 FROM task_integrations WHERE id = c_legacy AND "organizationId" = c_org AND "parentTaskId" = c_parent AND "subtaskId" = c_origin
     AND "sourceVersionId" = c_version AND "deliverableId" = c_copy AND "integratedBy" = 3 AND "referenceKind" IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'reconcile refused: the surviving integration is not the verified one'; END IF;

  -- 3. The same file, submitted once by user 7 and approved by user 3; its copy sent back by user 2. One version each.
  PERFORM 1 FROM task_deliverables d
     JOIN task_deliverable_versions v ON v."deliverableId" = d.id AND v.id = c_version
     JOIN task_deliverables cd ON cd.id = c_copy
     JOIN task_deliverable_versions cv ON cv."deliverableId" = cd.id AND cv.id = c_copy_v
   WHERE d.id = c_design AND d."taskId" = c_origin AND d."organizationId" = c_org AND d."withdrawnAt" IS NULL
     AND cd."taskId" = c_parent AND cd."organizationId" = c_org AND cd."withdrawnAt" IS NULL
     AND v."versionNumber" = 1 AND v."submittedBy" = 7 AND v."submittedAt" IS NOT NULL AND v."approvalStatus" = 'APPROVED'
     AND v."decidedBy" = 3 AND v."decidedAt" = '2026-12-02 11:40:34.233+00'
     AND cv."versionNumber" = 1 AND cv."submittedBy" = 3 AND cv."submittedAt" = '2026-12-02 11:40:57.838+00'
     AND cv."approvalStatus" = 'CHANGES_REQUESTED' AND cv."decidedBy" = 2 AND cv."decidedAt" = '2026-12-02 11:41:16.110+00'
     AND v."storageKey" IS NOT DISTINCT FROM cv."storageKey" AND v."driveFileId" IS NOT DISTINCT FROM cv."driveFileId"
     AND COALESCE(v."storageKey", v."driveFileId") IS NOT NULL
     AND (SELECT COUNT(*) FROM task_deliverable_versions x WHERE x."deliverableId" IN (c_design, c_copy)) = 2;
  IF NOT FOUND THEN RAISE EXCEPTION 'reconcile refused: the original or copied version is not as verified'; END IF;

  -- 4. Project, parent, origin subtask and target status are eligible.
  PERFORM 1 FROM projects p JOIN project_statuses s ON s.id = p."statusId"
   WHERE p.id = c_project AND p."organizationId" = c_org AND p."deletedAt" IS NULL AND p."archivedAt" IS NULL
     AND NOT s."isCompleted" AND NOT s."isArchived";
  IF NOT FOUND THEN RAISE EXCEPTION 'reconcile refused: the project is not active'; END IF;
  PERFORM 1 FROM tasks t JOIN task_statuses s ON s.id = t."statusId"
   WHERE t.id = c_parent AND t."organizationId" = c_org AND t."projectId" = c_project AND t."parentTaskId" IS NULL
     AND t."deletedAt" IS NULL AND NOT s."isCompleted";
  IF NOT FOUND THEN RAISE EXCEPTION 'reconcile refused: the parent task is not active'; END IF;
  PERFORM 1 FROM tasks t JOIN task_statuses s ON s.id = t."statusId"
   WHERE t.id = c_origin AND t."organizationId" = c_org AND t."projectId" = c_project AND t."parentTaskId" = c_parent
     AND t."deletedAt" IS NULL AND t."assigneeId" = 7 AND s.name = 'Under Review';
  IF NOT FOUND THEN RAISE EXCEPTION 'reconcile refused: the original subtask is not under review by its verified assignee'; END IF;
  PERFORM 1 FROM task_statuses WHERE id = c_revision AND "organizationId" = c_org AND name = 'Revision Required'
     AND NOT "isCompleted" AND NOT "isArchived";
  IF NOT FOUND THEN RAISE EXCEPTION 'reconcile refused: the Revision Required status is not as verified'; END IF;

  -- 5. The two unnecessary subtasks: Pending, zero progress, verified assignees and links, and no mention anywhere else.
  SELECT COUNT(*) INTO n
    FROM (VALUES (c_link_a, c_sub_a, 3), (c_link_b, c_sub_b, 7)) e(link, sub, assignee)
    JOIN design_revision_subtasks l ON l.id = e.link AND l."subtaskId" = e.sub AND l."taskId" = c_parent
         AND l."deliverableId" = c_copy AND l."versionId" = c_copy_v AND l."organizationId" = c_org
    JOIN tasks t ON t.id = e.sub AND t."parentTaskId" = c_parent AND t."projectId" = c_project AND t."organizationId" = c_org
         AND t."assigneeId" = e.assignee AND t.progress = 0 AND t."deletedAt" IS NULL
    JOIN task_statuses s ON s.id = t."statusId" AND s.name = 'Pending';
  IF n <> 2 THEN RAISE EXCEPTION 'reconcile refused: the unnecessary subtasks are not both Pending with zero progress as verified'; END IF;
  SELECT COALESCE(jsonb_object_agg(o_table || '.' || o_column, o_rows), '{}') INTO actual
    FROM lineage_reference_counts(ARRAY[c_sub_a, c_sub_b, c_link_a, c_link_b]);
  IF actual <> c_expected THEN
    RAISE EXCEPTION 'reconcile refused: unreviewed dependencies on the unnecessary subtasks: found %, reviewed %', actual, c_expected;
  END IF;

  -- 6. Quarantine, then remove, the five dangling rows; then close the gap that produced them.
  INSERT INTO task_integration_quarantine (id, "organizationId", "parentTaskId", "subtaskId", "sourceVersionId", "deliverableId",
      "integratedBy", "createdAt", "updatedAt", "originalRow", reason, "approvalRef", "quarantinedBy")
  SELECT i.id, i."organizationId", i."parentTaskId", i."subtaskId", i."sourceVersionId", i."deliverableId",
      i."integratedBy", i."createdAt", i."updatedAt", to_jsonb(i), 'ALL_REFERENCES_MISSING', in_ref, operator_id
    FROM task_integrations i WHERE i.id = ANY (c_dangling);
  DELETE FROM task_integrations i USING task_integration_quarantine q WHERE i.id = q.id AND to_jsonb(i) = q."originalRow";
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 5 THEN RAISE EXCEPTION 'reconcile refused: % dangling rows were moved, expected 5', n; END IF;
  PERFORM lineage_enforce_integration_keys();

  -- 7. The parent references the original design.
  INSERT INTO task_integrations (id, "organizationId", "parentTaskId", "subtaskId", "sourceVersionId", "deliverableId", "integratedBy",
      "referenceKind", "canonicalDeliverableId", "createdAt", "updatedAt")
  SELECT canon_id, "organizationId", "parentTaskId", "subtaskId", "sourceVersionId", c_design, "integratedBy", 'CANONICAL', c_design, now(), now()
    FROM task_integrations WHERE id = c_legacy;

  -- 8. The two decisions that were made, copied from the rows that recorded them.
  INSERT INTO design_review_decisions (id, "organizationId", "deliverableId", "versionId", "reviewTaskId", "stageKey", decision,
      "decisionComment", "decidedBy", "decidedAt", provenance, "legacyVersionId")
  SELECT manager_id, c_org, c_design, c_version, c_origin, 'manager', v."approvalStatus"::text, v."decisionComment", v."decidedBy", v."decidedAt",
         'LEGACY_VERSION_FIELDS', v.id FROM task_deliverable_versions v WHERE v.id = c_version
  UNION ALL
  SELECT owner_id, c_org, c_design, c_version, c_parent, 'owner', v."approvalStatus"::text, v."decisionComment", v."decidedBy", v."decidedAt",
         'LEGACY_COPY_VERSION_FIELDS', v.id FROM task_deliverable_versions v WHERE v.id = c_copy_v;

  -- 9. That change request is revision round 1 on the original subtask.
  INSERT INTO design_revision_rounds (id, "organizationId", "deliverableId", "originTaskId", "roundNumber", status, "answersVersionId",
      "openedByDecisionId", "openedBy", "openedAt", provenance)
  SELECT round_id, c_org, c_design, c_origin, 1, 'OPEN', d."versionId", d.id, d."decidedBy", d."decidedAt", 'LEGACY_IMPORT'
    FROM design_review_decisions d WHERE d.id = owner_id;

  -- 10. The reviewed mapping, active from this transaction on.
  INSERT INTO design_lineage_links (id, "organizationId", "legacyIntegrationId", "legacyCopyDeliverableId", "legacyCopyVersionId", "originSubtaskId",
      "parentTaskId", "canonicalDeliverableId", "canonicalIntegrationId", status, "approvalRef", evidence, "reviewedBy", "reviewedAt", "activatedAt")
  SELECT link_id, c_org, c_legacy, c_copy, c_copy_v, c_origin, c_parent, c_design, canon_id, 'ACTIVATED', in_ref,
      jsonb_build_object('manifestFingerprint', in_print,
        'basis', jsonb_build_array('same stored file reference', 'same Drive file reference', 'persisted integration record'),
        'parentSubmission', jsonb_build_object('submittedBy', cv."submittedBy", 'submittedAt', cv."submittedAt", 'employeeAttempt', false),
        'retiredRevisionSubtasks', to_jsonb(ARRAY[c_sub_a, c_sub_b]), 'retiredRevisionLinks', to_jsonb(ARRAY[c_link_a, c_link_b]),
        'quarantinedIntegrations', to_jsonb(c_dangling)),
      a."issuedByUserId", a."issuedAt", now()
    FROM task_deliverable_versions cv, lineage_reconciliation_approvals a WHERE cv.id = c_copy_v AND a."approvalRef" = in_ref;

  -- 11. The original subtask is ready for its assignee to revise.
  UPDATE tasks SET "statusId" = c_revision, "updatedBy" = operator_id, "updatedAt" = now() WHERE id = c_origin;
  -- 12. The unnecessary subtasks leave active work; every record they own stays.
  UPDATE tasks SET "deletedAt" = now(), "deletedBy" = operator_id, "updatedBy" = operator_id, "updatedAt" = now() WHERE id IN (c_sub_a, c_sub_b);
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 2 THEN RAISE EXCEPTION 'reconcile refused: % subtasks were retired, expected 2', n; END IF;

  -- 13. Three activity rows: one per task whose state this changed.
  INSERT INTO task_activity_logs (id, "organizationId", "taskId", "userId", action, details, "createdAt", "updatedAt")
  SELECT gen_random_uuid(), c_org, e.task, operator_id, 'UPDATED',
         jsonb_build_object('reason', e.reason, 'lineageLinkId', link_id, 'revisionRoundId', round_id, 'approvalRef', in_ref), now(), now()
    FROM (VALUES (c_origin, 'LEGACY_LINEAGE_REOPENED'), (c_sub_a, 'LEGACY_REVISION_SUBTASK_RETIRED'),
                 (c_sub_b, 'LEGACY_REVISION_SUBTASK_RETIRED')) e(task, reason);
  RAISE NOTICE 'reconciled: lineage link %, revision round %', link_id, round_id;
END $$;
COMMIT;
