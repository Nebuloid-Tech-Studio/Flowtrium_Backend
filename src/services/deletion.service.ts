import { Op, QueryTypes, Transaction } from 'sequelize';
import sequelize from '../config/database';
import { OrganizationSetting } from '../models/organization.model';
import { User } from '../models/user.model';
import { Role } from '../models/role.model';
import { AdminError, findManagedOrganization, findManagedUser } from './admin.service';
import { logAdminAction } from './audit.service';
import { getStorageProvider } from './storage.service';
import { isPrivateKey, removePrivateFile } from './design-storage';

export const DELETION_GRACE_DAYS = 30;

const SYSTEM_ACTOR = 'system';

function gracePeriodEnd(): Date {
  return new Date(Date.now() + DELETION_GRACE_DAYS * 24 * 60 * 60 * 1000);
}

function describeUser(user: User): string {
  return `${user.firstName} ${user.lastName} (${user.email})`;
}

/** Another Owner of the same organization who can take over a deleted user's work. */
async function findHeir(user: User): Promise<User | null> {
  return User.findOne({
    where: { organizationId: user.organizationId, id: { [Op.ne]: user.id }, deletionScheduledFor: null },
    include: [{ model: Role, attributes: [], where: { name: 'Owner' } }],
    order: [['id', 'ASC']],
  });
}

// ---------- Organizations ----------

export async function scheduleOrganizationDeletion(organizationId: string, actorEmail: string) {
  const organization = await findManagedOrganization(organizationId);
  if (organization.deletionScheduledFor) {
    throw new AdminError('This organization is already scheduled for deletion', 409);
  }

  await organization.update({ deletionScheduledFor: gracePeriodEnd() });
  // Ends every session in the organization immediately.
  await User.update({ refreshToken: null }, { where: { organizationId } });
  await logAdminAction(actorEmail, 'ORGANIZATION_DELETION_SCHEDULED', 'ORGANIZATION', organization.id, organization.companyName);
  return { id: organization.id, deletionScheduledFor: organization.deletionScheduledFor };
}

export async function cancelOrganizationDeletion(organizationId: string, actorEmail: string) {
  const organization = await findManagedOrganization(organizationId);
  if (!organization.deletionScheduledFor) {
    throw new AdminError('This organization is not scheduled for deletion', 409);
  }

  await organization.update({ deletionScheduledFor: null });
  await logAdminAction(actorEmail, 'ORGANIZATION_DELETION_CANCELLED', 'ORGANIZATION', organization.id, organization.companyName);
  return { id: organization.id };
}

/** Permanently removes an organization and everything in it. `confirmName` is omitted only by the scheduled job. */
export async function purgeOrganization(organizationId: string, actorEmail: string, confirmName?: string) {
  const organization = await findManagedOrganization(organizationId);
  if (!organization.deletionScheduledFor) {
    throw new AdminError('Schedule the organization for deletion first', 409);
  }
  if (confirmName !== undefined && confirmName.trim() !== organization.companyName) {
    throw new AdminError('The name you typed does not match. Nothing was deleted.', 400);
  }

  const files = await sequelize.query<{ storageKey: string }>(
    `SELECT "storageKey" FROM "task_attachments"
       WHERE "organizationId" = :id AND "storageKey" IS NOT NULL AND "driveFileId" IS NULL
     UNION
     SELECT "storageKey" FROM "task_deliverable_versions"
       WHERE "organizationId" = :id AND "storageKey" IS NOT NULL AND "driveFileId" IS NULL
     UNION
     SELECT "storageKey" FROM "project_attachments"
       WHERE "organizationId" = :id AND "storageKey" IS NOT NULL AND "driveFileId" IS NULL`,
    { replacements: { id: organizationId }, type: QueryTypes.SELECT },
  );

  // Tables from the licensing and support steps. A purge must not fail on a database where their migration has
  // not been applied yet, so each cleanup runs only when its table exists. Missing tables are skipped, never created.
  const optionalTables = [
    'design_file_expirations',
    'support_ticket_messages',
    'support_tickets',
    'organization_upgrade_requests',
    'organization_entitlements',
  ];
  const existingTables = new Set<string>();
  for (const name of optionalTables) {
    const [row] = await sequelize.query<{ regclass: string | null }>(
      'SELECT to_regclass(:name) AS "regclass"',
      { replacements: { name: `public.${name}` }, type: QueryTypes.SELECT },
    );
    if (row?.regclass) existingTables.add(name);
  }

  // Order matters: rows that block deletion (no cascade) are removed before what they point to.
  const statements = [
    'DELETE FROM "attendance_sessions" WHERE "organizationId" = :id',
    'DELETE FROM "device_agents" WHERE "organizationId" = :id',
    ...(existingTables.has('design_file_expirations')
      ? ['DELETE FROM "design_file_expirations" WHERE "organizationId" = :id']
      : []),
    'DELETE FROM "deliverable_version_annotations" WHERE "organizationId" = :id',
    'DELETE FROM "task_deliverable_versions" WHERE "organizationId" = :id',
    'DELETE FROM "project_attachments" WHERE "organizationId" = :id',
    'DELETE FROM "project_file_folders" WHERE "organizationId" = :id',
    'DELETE FROM "activity_events" WHERE "organizationId" = :id',
    'DELETE FROM "chat_space_invites" WHERE "organizationId" = :id',
    'DELETE FROM "chat_reads" WHERE "organizationId" = :id',
    'DELETE FROM "user_capacities" WHERE "organizationId" = :id',
    'DELETE FROM "user_preferences" WHERE "organizationId" = :id',
    'DELETE FROM "project_milestones" WHERE "organizationId" = :id',
    'DELETE FROM "projects" WHERE "organizationId" = :id',
    'DELETE FROM "tasks" WHERE "organizationId" = :id',
    'DELETE FROM "user_google_calendar_credentials" WHERE "organizationId" = :id',
    'DELETE FROM "user_google_chat_credentials" WHERE "organizationId" = :id',
    'DELETE FROM "chat_direct_conversations" WHERE "organizationId" = :id',
    'DELETE FROM "chat_spaces" WHERE "organizationId" = :id',
    'DELETE FROM "notifications" WHERE "organizationId" = :id',
    'DELETE FROM "organization_chat_spaces" WHERE "organizationId" = :id',
    'DELETE FROM "organization_integrations" WHERE "organizationId" = :id',
    // WorkZen rows hold encrypted tokens, so they must not outlive the organization.
    'DELETE FROM "workzen_live_sessions" WHERE "organizationId" = :id',
    'DELETE FROM "workzen_viewer_links" WHERE "organizationId" = :id',
    'DELETE FROM "workzen_webhook_events" WHERE "organizationId" = :id',
    'DELETE FROM "workzen_webhook_subscriptions" WHERE "organizationId" = :id',
    'DELETE FROM "workzen_employee_mappings" WHERE "organizationId" = :id',
    'DELETE FROM "workzen_oauth_states" WHERE "organizationId" = :id',
    'DELETE FROM "workzen_connections" WHERE "organizationId" = :id',
    'DELETE FROM "access_requests" WHERE "organizationId" = :id OR "email" IN (SELECT "email" FROM "users" WHERE "organizationId" = :id)',
    'DELETE FROM "users" WHERE "organizationId" = :id',
    'DELETE FROM "roles" WHERE "organizationId" = :id',
    // Support tickets: messages first, because their ticket foreign key is ON DELETE RESTRICT.
    ...(existingTables.has('support_ticket_messages') && existingTables.has('support_tickets')
      ? ['DELETE FROM "support_ticket_messages" WHERE "ticketId" IN (SELECT "id" FROM "support_tickets" WHERE "organizationId" = :id)']
      : []),
    ...(existingTables.has('support_tickets')
      ? ['DELETE FROM "support_tickets" WHERE "organizationId" = :id']
      : []),
    // Upgrade requests and entitlements: foreign keys are ON DELETE RESTRICT, so they must go before the organization.
    ...(existingTables.has('organization_upgrade_requests')
      ? ['DELETE FROM "organization_upgrade_requests" WHERE "organizationId" = :id']
      : []),
    ...(existingTables.has('organization_entitlements')
      ? ['DELETE FROM "organization_entitlements" WHERE "organizationId" = :id']
      : []),
    'DELETE FROM "organization_settings" WHERE "id" = :id',
  ];

  await sequelize.transaction(async (transaction) => {
    for (const sql of statements) {
      await sequelize.query(sql, { replacements: { id: organizationId }, transaction });
    }
  });

  // Files are removed only after the database delete has committed.
  const storage = getStorageProvider();
  await Promise.all(
    files.map((file) =>
      isPrivateKey(file.storageKey) ? removePrivateFile(file.storageKey) : storage.remove(file.storageKey),
    ),
  );

  await logAdminAction(actorEmail, 'ORGANIZATION_DELETED', 'ORGANIZATION', organization.id, organization.companyName);
  return { id: organization.id };
}

// Without reassignment, deleting a user would cascade-delete every project they created, own or manage.
const REASSIGNED_COLUMNS: Array<[string, string]> = [
  ['projects', 'createdBy'],
  ['projects', 'managerId'],
  ['projects', 'ownerId'],
  ['tasks', 'createdBy'],
  ['project_statuses', 'createdBy'],
  ['task_statuses', 'createdBy'],
  ['project_templates', 'createdBy'],
  ['task_attachments', 'uploadedBy'],
  ['task_deliverables', 'createdBy'],
  ['task_deliverable_versions', 'uploadedBy'],
  ['project_attachments', 'uploadedBy'],
  ['project_file_folders', 'createdBy'],
];

/** Hands a user's work to `heirId`, then removes the user. Must run inside the caller's transaction. */
export async function reassignWorkAndDeleteUser(user: User, heirId: number, transaction: Transaction): Promise<void> {
  const run = (sql: string) =>
    sequelize.query(sql, { replacements: { from: user.id, to: heirId, email: user.email }, transaction });

  for (const [table, column] of REASSIGNED_COLUMNS) {
    await run(`UPDATE "${table}" SET "${column}" = :to WHERE "${column}" = :from`);
  }
  // Task history says who did what, and removing an account must not rewrite it or lose it. The history only takes new
  // entries, so each one is written again under the heir's account with the name of the person who made it.
  await sequelize.query(
    `INSERT INTO "task_activity_logs" ("id", "organizationId", "taskId", "userId", "action", "details", "createdAt", "updatedAt")
     SELECT gen_random_uuid(), "organizationId", "taskId", :to, "action",
            jsonb_build_object('formerActorId', CAST(:from AS integer), 'formerActorName', CAST(:name AS text))
              || COALESCE("details", CAST('{}' AS jsonb)),
            "createdAt", "updatedAt"
       FROM "task_activity_logs" WHERE "userId" = :from`,
    { replacements: { from: user.id, to: heirId, name: user.name || user.email }, transaction },
  );
  await run('DELETE FROM "task_activity_logs" WHERE "userId" = :from');
  await run('DELETE FROM "user_google_calendar_credentials" WHERE "userId" = :from');
  await run('DELETE FROM "user_google_chat_credentials" WHERE "userId" = :from');
  await run('DELETE FROM "workzen_live_sessions" WHERE "ownerUserId" = :from OR "employeeUserId" = :from');
  await run('DELETE FROM "workzen_viewer_links" WHERE "userId" = :from');
  await run('DELETE FROM "workzen_employee_mappings" WHERE "userId" = :from');
  await run('DELETE FROM "workzen_oauth_states" WHERE "userId" = :from');
  await run('UPDATE "workzen_connections" SET "connectedByUserId" = NULL WHERE "connectedByUserId" = :from');
  await run('DELETE FROM "chat_direct_conversations" WHERE "userLowId" = :from OR "userHighId" = :from');
  await run('DELETE FROM "notifications" WHERE "userId" = :from');
  await run('UPDATE "notifications" SET "actorId" = NULL WHERE "actorId" = :from');
  await run('DELETE FROM "access_requests" WHERE "email" = :email');
  await run('DELETE FROM "users" WHERE "id" = :from');
}

// ---------- Users ----------

export async function scheduleUserDeletion(userId: number, actorEmail: string) {
  const user = await findManagedUser(userId);
  if (user.deletionScheduledFor) {
    throw new AdminError('This user is already scheduled for deletion', 409);
  }
  if (!(await findHeir(user))) {
    throw new AdminError("No other Owner can take over this user's work. Delete the organization instead.", 409);
  }

  await user.update({ deletionScheduledFor: gracePeriodEnd(), refreshToken: null });
  await logAdminAction(actorEmail, 'USER_DELETION_SCHEDULED', 'USER', user.id, describeUser(user));
  return { id: user.id, deletionScheduledFor: user.deletionScheduledFor };
}

export async function cancelUserDeletion(userId: number, actorEmail: string) {
  const user = await findManagedUser(userId);
  if (!user.deletionScheduledFor) {
    throw new AdminError('This user is not scheduled for deletion', 409);
  }

  await user.update({ deletionScheduledFor: null });
  await logAdminAction(actorEmail, 'USER_DELETION_CANCELLED', 'USER', user.id, describeUser(user));
  return { id: user.id };
}

/** Hands the user's work to another Owner, then removes the user. `confirmEmail` is omitted only by the scheduled job. */
export async function purgeUser(userId: number, actorEmail: string, confirmEmail?: string) {
  const user = await findManagedUser(userId);
  if (!user.deletionScheduledFor) {
    throw new AdminError('Schedule the user for deletion first', 409);
  }
  if (confirmEmail !== undefined && confirmEmail.trim().toLowerCase() !== user.email.toLowerCase()) {
    throw new AdminError('The email you typed does not match. Nothing was deleted.', 400);
  }

  const heir = await findHeir(user);
  if (!heir) {
    throw new AdminError("No other Owner can take over this user's work. Delete the organization instead.", 409);
  }

  await sequelize.transaction((transaction) => reassignWorkAndDeleteUser(user, heir.id, transaction));

  await logAdminAction(actorEmail, 'USER_DELETED', 'USER', user.id, describeUser(user));
  return { id: user.id };
}

// ---------- Scheduled job ----------

export async function purgeDueDeletions(): Promise<void> {
  const now = new Date();

  const organizations = await OrganizationSetting.findAll({
    where: { deletionScheduledFor: { [Op.lte]: now } },
    attributes: ['id'],
  });
  for (const organization of organizations) {
    try {
      await purgeOrganization(organization.id, SYSTEM_ACTOR);
    } catch (err) {
      console.error(`Scheduled deletion of organization ${organization.id} failed:`, err);
    }
  }

  const users = await User.findAll({ where: { deletionScheduledFor: { [Op.lte]: now } }, attributes: ['id'] });
  for (const user of users) {
    try {
      await purgeUser(user.id, SYSTEM_ACTOR);
    } catch (err) {
      console.error(`Scheduled deletion of user ${user.id} failed:`, err);
    }
  }
}
