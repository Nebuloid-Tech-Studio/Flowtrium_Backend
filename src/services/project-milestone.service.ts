import { Project } from '../models/project.model';
import { ProjectMilestone } from '../models/project-milestone.model';
import { Role as RoleEnum } from '../types';
import { recordActivity } from './activity-event.service';
import { canSeeProject } from './project-visibility.service';

export interface MilestoneActor {
  userId: number;
  role: RoleEnum;
}

export interface MilestoneInput {
  title?: string;
  description?: string | null;
  dueDate?: string;
  completed?: boolean;
}

async function findProject(organizationId: string, projectId: string): Promise<Project> {
  const project = await Project.findOne({
    where: { id: projectId, organizationId },
    attributes: ['id', 'managerId'],
  });
  if (!project) {
    throw new Error('Project not found');
  }
  return project;
}

/** The Owner manages every project's milestones; a manager manages the projects they run. */
function assertCanManage(actor: MilestoneActor, project: Project): void {
  const runsProject = actor.role === RoleEnum.MANAGER && project.managerId === actor.userId;
  if (actor.role !== RoleEnum.OWNER && !runsProject) {
    throw new Error('Forbidden');
  }
}

export async function listMilestones(
  organizationId: string,
  projectId: string,
  viewer?: { userId: number; role: RoleEnum },
): Promise<ProjectMilestone[]> {
  await findProject(organizationId, projectId);
  if (viewer && !(await canSeeProject(organizationId, viewer.role, viewer.userId, projectId))) {
    throw new Error('Project not found');
  }
  return ProjectMilestone.findAll({
    where: { organizationId, projectId },
    order: [['dueDate', 'ASC'], ['createdAt', 'ASC']],
  });
}

export async function createMilestone(
  organizationId: string,
  projectId: string,
  actor: MilestoneActor,
  data: { title: string; description?: string | null; dueDate: string },
): Promise<ProjectMilestone> {
  assertCanManage(actor, await findProject(organizationId, projectId));
  const milestone = await ProjectMilestone.create({
    organizationId,
    projectId,
    title: data.title.trim(),
    description: data.description ?? null,
    dueDate: data.dueDate,
    createdBy: actor.userId,
  });
  void recordActivity({
    organizationId,
    userId: actor.userId,
    action: 'MILESTONE_ADDED',
    projectId,
    subject: milestone.title,
    details: { dueDate: milestone.dueDate },
  });
  return milestone;
}

async function findMilestone(organizationId: string, projectId: string, milestoneId: string): Promise<ProjectMilestone> {
  const milestone = await ProjectMilestone.findOne({ where: { id: milestoneId, organizationId, projectId } });
  if (!milestone) {
    throw new Error('Milestone not found');
  }
  return milestone;
}

export async function updateMilestone(
  organizationId: string,
  projectId: string,
  milestoneId: string,
  actor: MilestoneActor,
  data: MilestoneInput,
): Promise<ProjectMilestone> {
  assertCanManage(actor, await findProject(organizationId, projectId));
  const milestone = await findMilestone(organizationId, projectId, milestoneId);

  const changes: Record<string, unknown> = { updatedBy: actor.userId };
  if (data.title !== undefined) changes.title = data.title.trim();
  if (data.description !== undefined) changes.description = data.description;
  if (data.dueDate !== undefined) changes.dueDate = data.dueDate;
  // Ticking a milestone keeps the first time it was completed; unticking clears it.
  const wasDone = milestone.completedAt !== null;
  if (data.completed !== undefined) {
    changes.completedAt = data.completed ? milestone.completedAt ?? new Date() : null;
  }
  await milestone.update(changes);
  if (data.completed !== undefined && data.completed !== wasDone) {
    void recordActivity({
      organizationId,
      userId: actor.userId,
      action: data.completed ? 'MILESTONE_COMPLETED' : 'MILESTONE_REOPENED',
      projectId,
      subject: milestone.title,
    });
  }
  return milestone;
}

export async function removeMilestone(
  organizationId: string,
  projectId: string,
  milestoneId: string,
  actor: MilestoneActor,
): Promise<void> {
  assertCanManage(actor, await findProject(organizationId, projectId));
  const milestone = await findMilestone(organizationId, projectId, milestoneId);
  await milestone.destroy();
  void recordActivity({
    organizationId,
    userId: actor.userId,
    action: 'MILESTONE_REMOVED',
    projectId,
    subject: milestone.title,
  });
}
