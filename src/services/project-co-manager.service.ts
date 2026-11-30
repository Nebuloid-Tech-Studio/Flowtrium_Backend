import { Project } from '../models/project.model';
import { User } from '../models/user.model';
import { Role } from '../models/role.model';
import { ProjectCoManager } from '../models/project-co-manager.model';
import { ProjectDeletionRequest, DeletionRequestStatus } from '../models/project-deletion-request.model';
import { Role as RoleEnum } from '../types';
import { notify } from './notification.service';
import { accessChecker } from './notification-access';
import { compose, safeNotice } from './notification-messages';
import { actorName } from './notification-actor';
import { recordActivity } from './activity-event.service';

/**
 * Co-managers: Managers given a share of running one project. Only the project manager and the
 * Owner can add, change or remove them. A co-manager cannot add another co-manager and cannot
 * become the project manager. Deletion is requested by the project manager and decided by the Owner.
 */

export const CO_MANAGER_PERMISSION_KEYS = [
  'canCreateTasks',
  'canEditTasks',
  'canSubmitWork',
  'canApproveWork',
  'canAddEmployees',
  'canManageSubtasks',
] as const;

export type CoManagerPermissionKey = (typeof CO_MANAGER_PERMISSION_KEYS)[number];

/** What each permission is called in a notification. */
const PERMISSION_NAMES: Record<CoManagerPermissionKey, string> = {
  canCreateTasks: 'creating tasks',
  canEditTasks: 'editing tasks',
  canSubmitWork: 'submitting work',
  canApproveWork: 'approving work',
  canAddEmployees: 'adding employees',
  canManageSubtasks: 'managing subtasks',
};
export type CoManagerPermissions = Record<CoManagerPermissionKey, boolean>;

export interface CoManagerActor {
  userId: number;
  role: RoleEnum;
}

const NO_PERMISSIONS: CoManagerPermissions = {
  canCreateTasks: false,
  canEditTasks: false,
  canSubmitWork: false,
  canApproveWork: false,
  canAddEmployees: false,
  canManageSubtasks: false,
};

function toPermissions(row: ProjectCoManager): CoManagerPermissions {
  return {
    canCreateTasks: row.canCreateTasks,
    canEditTasks: row.canEditTasks,
    canSubmitWork: row.canSubmitWork,
    canApproveWork: row.canApproveWork,
    canAddEmployees: row.canAddEmployees,
    canManageSubtasks: row.canManageSubtasks,
  };
}

/** Sanitizes a permissions object from a request: unknown keys are dropped, missing ones are off. */
export function pickPermissions(input: Partial<Record<string, unknown>> | undefined): CoManagerPermissions {
  const out = { ...NO_PERMISSIONS };
  for (const key of CO_MANAGER_PERMISSION_KEYS) {
    out[key] = input?.[key] === true;
  }
  return out;
}

/** The permissions this user holds as a co-manager on this project, or null when they hold none. */
export async function coManagerPermissionsFor(
  organizationId: string,
  projectId: string,
  userId: number,
): Promise<CoManagerPermissions | null> {
  const row = await ProjectCoManager.findOne({ where: { organizationId, projectId, userId } });
  return row ? toPermissions(row) : null;
}

/** This user's permissions in each of these projects that they co-manage. */
export async function coManagerPermissionsForProjects(
  organizationId: string,
  userId: number,
  projectIds: string[],
): Promise<Map<string, CoManagerPermissions>> {
  const rows = await ProjectCoManager.findAll({ where: { organizationId, userId, projectId: projectIds } });
  return new Map(rows.map((row) => [row.projectId, toPermissions(row)]));
}

/** Projects this user co-manages. With `permission`, only those where that permission is on. */
export async function coManagedProjectIds(
  organizationId: string,
  userId: number,
  permission?: CoManagerPermissionKey,
): Promise<string[]> {
  const where: Record<string, any> = { organizationId, userId };
  if (permission) where[permission] = true;
  const rows = await ProjectCoManager.findAll({ where, attributes: ['projectId'] });
  return rows.map((row) => row.projectId);
}

export async function coManagerUserIds(organizationId: string, projectId: string): Promise<number[]> {
  const rows = await ProjectCoManager.findAll({ where: { organizationId, projectId }, attributes: ['userId'] });
  return rows.map((row) => row.userId);
}

async function ownerIds(organizationId: string): Promise<number[]> {
  const owners = await User.findAll({
    where: { organizationId, status: 'ACTIVE' },
    attributes: ['id'],
    include: [{ model: Role, attributes: [], where: { name: 'Owner', isSystem: true } }],
  });
  return owners.map((u) => u.id);
}

async function loadProject(organizationId: string, projectId: string): Promise<Project> {
  const project = await Project.findOne({ where: { id: projectId, organizationId }, attributes: ['id', 'name', 'managerId'] });
  if (!project) throw new Error('Project not found');
  return project;
}

/** Owner, or the project manager of this project. */
function runsProject(project: Project, actor: CoManagerActor): boolean {
  return actor.role === RoleEnum.OWNER || project.managerId === actor.userId;
}

async function assertCanView(organizationId: string, project: Project, actor: CoManagerActor): Promise<void> {
  if (runsProject(project, actor)) return;
  const row = await ProjectCoManager.findOne({ where: { organizationId, projectId: project.id, userId: actor.userId } });
  if (!row) throw new Error('Forbidden');
}

export async function listCoManagers(organizationId: string, projectId: string, actor: CoManagerActor) {
  const project = await loadProject(organizationId, projectId);
  await assertCanView(organizationId, project, actor);
  const rows = await ProjectCoManager.findAll({
    where: { organizationId, projectId },
    order: [['createdAt', 'ASC']],
  });
  const users = await User.findAll({
    where: { id: rows.map((r) => r.userId) },
    attributes: ['id', 'name', 'email', 'avatar'],
  });
  const byId = new Map(users.map((u) => [u.id, u]));
  return rows.map((row) => ({
    userId: row.userId,
    name: byId.get(row.userId)?.name ?? null,
    email: byId.get(row.userId)?.email ?? null,
    avatar: byId.get(row.userId)?.avatar ?? null,
    grantedBy: row.grantedBy,
    permissions: toPermissions(row),
  }));
}

/** Active Managers in the organization who could be made co-managers of this project. */
export async function listCoManagerCandidates(organizationId: string, projectId: string, actor: CoManagerActor) {
  const project = await loadProject(organizationId, projectId);
  if (!runsProject(project, actor)) throw new Error('Forbidden');

  const taken = new Set(await coManagerUserIds(organizationId, projectId));
  if (project.managerId !== null) taken.add(project.managerId);

  const managers = await User.findAll({
    where: { organizationId, status: 'ACTIVE' },
    attributes: ['id', 'name', 'email'],
    include: [{ model: Role, attributes: [], where: { name: 'Manager' } }],
    order: [['name', 'ASC']],
  });
  return managers
    .filter((u) => !taken.has(u.id))
    .map((u) => ({ id: u.id, name: u.name, email: u.email }));
}

async function assertIsManagerUser(organizationId: string, userId: number, projectManagerId: number | null) {
  const user = await User.findOne({
    where: { id: userId, organizationId, status: 'ACTIVE' },
    attributes: ['id', 'name'],
    include: [{ model: Role, attributes: ['name'] }],
  });
  if (!user) throw new Error('User not found in your organization');
  if ((user.role?.name ?? '').toLowerCase() !== 'manager') {
    throw new Error('Only a Manager can be a co-manager');
  }
  if (projectManagerId === userId) {
    throw new Error('The project manager is already in charge of this project');
  }
  return user;
}

export async function addCoManager(
  organizationId: string,
  projectId: string,
  userId: number,
  permissions: Partial<Record<string, unknown>> | undefined,
  actor: CoManagerActor,
) {
  const project = await loadProject(organizationId, projectId);
  if (!runsProject(project, actor)) throw new Error('Forbidden');

  const user = await assertIsManagerUser(organizationId, userId, project.managerId);
  const existing = await ProjectCoManager.findOne({ where: { organizationId, projectId, userId } });
  if (existing) throw new Error('This person is already a co-manager on this project');

  const perms = pickPermissions(permissions);
  await ProjectCoManager.create({ organizationId, projectId, userId, grantedBy: actor.userId, ...perms });

  void actorName(organizationId, actor.userId).then((name) =>
    notify({
      organizationId,
      recipients: [userId],
      actorId: actor.userId,
      type: 'PROJECT_UPDATED',
      ...compose.coManagerAdded({ actor: name, project: project.name }),
      projectId,
    }),
  );
  void recordActivity({
    organizationId,
    userId: actor.userId,
    action: 'CO_MANAGER_ADDED',
    projectId,
    subject: user.name,
    details: { memberId: userId, permissions: perms },
  });
  return { userId, permissions: perms };
}

export async function updateCoManager(
  organizationId: string,
  projectId: string,
  userId: number,
  permissions: Partial<Record<string, unknown>> | undefined,
  actor: CoManagerActor,
) {
  const project = await loadProject(organizationId, projectId);
  if (!runsProject(project, actor)) throw new Error('Forbidden');

  const row = await ProjectCoManager.findOne({ where: { organizationId, projectId, userId } });
  if (!row) throw new Error('This person is not a co-manager on this project');

  const perms = pickPermissions(permissions);
  const before = toPermissions(row);
  await row.update(perms);

  const changed = CO_MANAGER_PERMISSION_KEYS.filter((key) => before[key] !== perms[key]);
  if (changed.length > 0) {
    void actorName(organizationId, actor.userId).then((name) =>
      notify({
        organizationId,
        recipients: [userId],
        actorId: actor.userId,
        type: 'PROJECT_UPDATED',
        ...compose.coManagerChanged({
          actor: name,
          project: project.name,
          turnedOn: changed.filter((key) => perms[key]).map((key) => PERMISSION_NAMES[key]),
          turnedOff: changed.filter((key) => !perms[key]).map((key) => PERMISSION_NAMES[key]),
        }),
        projectId,
      }),
    );
    void recordActivity({
      organizationId,
      userId: actor.userId,
      action: 'CO_MANAGER_UPDATED',
      projectId,
      details: { memberId: userId, permissions: perms, changed },
    });
  }
  return { userId, permissions: perms };
}

export async function removeCoManager(
  organizationId: string,
  projectId: string,
  userId: number,
  actor: CoManagerActor,
) {
  const project = await loadProject(organizationId, projectId);
  if (!runsProject(project, actor)) throw new Error('Forbidden');

  const row = await ProjectCoManager.findOne({ where: { organizationId, projectId, userId } });
  if (!row) throw new Error('This person is not a co-manager on this project');
  await row.destroy();

  void notifyRemovedCoManager(organizationId, project, userId, actor.userId);
  void recordActivity({
    organizationId,
    userId: actor.userId,
    action: 'CO_MANAGER_REMOVED',
    projectId,
    details: { memberId: userId },
  });
  return { removed: true };
}

/** Names the project only if the person still takes part in it some other way. */
async function notifyRemovedCoManager(
  organizationId: string,
  project: { id: string; name: string },
  userId: number,
  actorId: number,
): Promise<void> {
  try {
    const access = await accessChecker(organizationId).check(
      { userId },
      { type: 'PROJECT_UPDATED', taskId: null, projectId: project.id },
    );
    await notify({
      organizationId,
      recipients: [userId],
      actorId,
      type: 'PROJECT_UPDATED',
      ...(access.readable
        ? {
            ...compose.coManagerRemoved({ actor: await actorName(organizationId, actorId), project: project.name }),
            projectId: project.id,
          }
        : safeNotice('coManagerRemoved')),
    });
  } catch (err) {
    console.error('Failed to send notification:', err);
  }
}

/* ---------- Deletion requests ---------- */

/** The project manager asks the Owner to delete the project. Only one request may be pending at a time. */
export async function requestProjectDeletion(organizationId: string, projectId: string, actor: CoManagerActor) {
  const project = await loadProject(organizationId, projectId);
  if (project.managerId !== actor.userId) throw new Error('Only the project manager can request deletion');

  const pending = await ProjectDeletionRequest.findOne({
    where: { organizationId, projectId, status: 'PENDING' },
  });
  if (pending) throw new Error('A deletion request for this project is already waiting for the Owner');

  const request = await ProjectDeletionRequest.create({
    organizationId,
    projectId,
    projectName: project.name,
    requestedBy: actor.userId,
    status: 'PENDING',
  });

  void notify({
    organizationId,
    recipients: await ownerIds(organizationId),
    actorId: actor.userId,
    type: 'PROJECT_UPDATED',
    ...compose.deletionRequested({ actor: await actorName(organizationId, actor.userId), project: project.name }),
    projectId,
  });
  void recordActivity({
    organizationId,
    userId: actor.userId,
    action: 'PROJECT_DELETION_REQUESTED',
    projectId,
    subject: project.name,
    details: { requestId: request.id },
  });
  return request;
}

export async function listDeletionRequests(organizationId: string, projectId: string, actor: CoManagerActor) {
  const project = await loadProject(organizationId, projectId);
  await assertCanView(organizationId, project, actor);
  const rows = await ProjectDeletionRequest.findAll({
    where: { organizationId, projectId },
    order: [['createdAt', 'DESC']],
    limit: 10,
  });
  return rows.map((r) => ({
    id: r.id,
    status: r.status as DeletionRequestStatus,
    requestedBy: r.requestedBy,
    decidedBy: r.decidedBy,
    decidedAt: r.decidedAt,
    createdAt: r.createdAt,
  }));
}

/**
 * The Owner approves or rejects a deletion request. Approval marks the request and returns the
 * project id; the controller then deletes the project with the existing deletion routine.
 */
export async function decideDeletionRequest(
  organizationId: string,
  requestId: string,
  decision: 'APPROVE' | 'REJECT',
  actor: CoManagerActor,
): Promise<{ projectId: string; approved: boolean }> {
  if (actor.role !== RoleEnum.OWNER) throw new Error('Only the Owner can decide a deletion request');

  const request = await ProjectDeletionRequest.findOne({ where: { id: requestId, organizationId } });
  if (!request) throw new Error('Deletion request not found');
  if (request.status !== 'PENDING') throw new Error('This deletion request was already decided');

  const approved = decision === 'APPROVE';
  await request.update({
    status: approved ? 'APPROVED' : 'REJECTED',
    decidedBy: actor.userId,
    decidedAt: new Date(),
  });

  const project = await Project.findOne({ where: { id: request.projectId, organizationId }, attributes: ['managerId'] });
  if (!approved) {
    void notify({
      organizationId,
      recipients: [project?.managerId ?? request.requestedBy],
      actorId: actor.userId,
      type: 'PROJECT_UPDATED',
      ...compose.deletionRejected({
        actor: await actorName(organizationId, actor.userId),
        project: request.projectName,
      }),
      projectId: request.projectId,
    });
  }
  void recordActivity({
    organizationId,
    userId: actor.userId,
    action: approved ? 'PROJECT_DELETION_APPROVED' : 'PROJECT_DELETION_REJECTED',
    projectId: request.projectId,
    subject: request.projectName,
    details: { requestId: request.id },
  });
  return { projectId: request.projectId, approved };
}

/** Project ids where the user is manager or co-manager (permission optional, see coManagedProjectIds). */
export async function managedOrCoManagedProjectIds(organizationId: string, userId: number): Promise<string[]> {
  const [managed, co] = await Promise.all([
    Project.findAll({ where: { organizationId, managerId: userId }, attributes: ['id'] }),
    coManagedProjectIds(organizationId, userId),
  ]);
  return [...new Set([...managed.map((p) => p.id), ...co])];
}
