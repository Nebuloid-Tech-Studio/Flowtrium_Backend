-- The reviewed permission manifest of the application's database role. Included by the other files, inside a transaction.
-- One row per table of the backend; nothing else is granted on tables. Rights follow from the code: a right is listed only when a
-- service, job or bootstrap step uses it. Cascades and foreign-key checks run with the table owner's rights and need none here.
-- SELECT ... FOR UPDATE needs UPDATE. A new table or a new kind of write goes here first, then 03-grants.sql is run again.
CREATE TEMP TABLE application_manifest (tbl text PRIMARY KEY, privileges text NOT NULL, optional boolean NOT NULL DEFAULT false) ON COMMIT DROP;

-- Append-only or fixed reference data.
INSERT INTO application_manifest SELECT unnest(ARRAY[
  'admin_audit_logs', 'design_revision_subtasks', 'modules', 'permissions']), 'SELECT, INSERT';

-- Written once, and removed with what they belong to.
INSERT INTO application_manifest SELECT unnest(ARRAY[
  'activity_events', 'chat_space_invites', 'chat_spaces', 'deliverable_version_annotations', 'organization_chat_spaces',
  'organization_non_working_days', 'project_members', 'project_template_tasks', 'role_permissions', 'roles', 'task_activity_logs',
  'task_integrations', 'task_members', 'workzen_webhook_events']), 'SELECT, INSERT, DELETE';

-- Changed, but never deleted by the application itself.
INSERT INTO application_manifest SELECT unnest(ARRAY[
  'attendance_breaks', 'organization_approval_workflows', 'organization_project_defaults', 'organization_role_permissions',
  'organization_working_schedules', 'project_deletion_requests', 'project_statuses', 'task_statuses']), 'SELECT, INSERT, UPDATE';

-- Nothing creates these rows today; disconnecting WorkZen and removing an account or an organisation delete them.
INSERT INTO application_manifest VALUES ('workzen_employee_mappings', 'SELECT, DELETE');

-- Ordinary working data. Reviewed table by table: each is created, changed and deleted by the application. The restricted-role test
-- suites fail when a write that is granted here is not used, and 04-verify-role.sql when the role holds anything beyond these four rights.
INSERT INTO application_manifest SELECT unnest(ARRAY[
  'access_requests', 'attendance_sessions', 'chat_direct_conversations', 'chat_reads', 'departments', 'design_file_expirations',
  'device_agents', 'invitations', 'notifications', 'organization_entitlements', 'organization_holidays', 'organization_integrations',
  'organization_settings', 'organization_upgrade_requests', 'project_attachments', 'project_co_managers', 'project_file_folders',
  'project_milestones', 'project_templates', 'projects', 'task_attachments', 'task_comments', 'task_deliverable_versions',
  'task_deliverables', 'tasks', 'user_capacities', 'user_google_calendar_credentials', 'user_google_chat_credentials',
  'user_permission_overrides', 'user_preferences', 'users', 'workzen_connections', 'workzen_live_sessions', 'workzen_oauth_states',
  'workzen_viewer_links', 'workzen_webhook_subscriptions']), 'SELECT, INSERT, UPDATE, DELETE';

-- Created by their own migrations and not used by a registered model. Only the organisation purge touches them, if they exist.
INSERT INTO application_manifest VALUES
  ('support_tickets', 'SELECT, DELETE', true),
  ('support_ticket_messages', 'SELECT, DELETE', true);

-- The canonical-lineage tables are absent on purpose: no released backend uses them. The release that does adds exactly what it
-- needs (at most SELECT and INSERT on history, never DELETE or TRUNCATE) here.
