import { Op } from 'sequelize';
import { Project } from '../models/project.model';
import { ProjectMember } from '../models/project-member.model';
import { Task } from '../models/task.model';
import { ProjectCoManager } from '../models/project-co-manager.model';
import { Role as RoleEnum } from '../types';

/**
 * Who may open a project's details (team, milestones): the Owner sees every project; a manager sees
 * the projects they run or co-manage; anyone else sees a project they are a member of or hold a task on
 * (so an employee given a task can see that project by default).
 */
export async function canSeeProject(
  organizationId: string,
  role: RoleEnum,
  userId: number,
  projectId: string,
): Promise<boolean> {
  if (role === RoleEnum.OWNER) return true;

  const project = await Project.findOne({ where: { id: projectId, organizationId }, attributes: ['id', 'managerId'] });
  if (!project) return false;
  if (role === RoleEnum.MANAGER) {
    if (project.managerId === userId) return true;
    const co = await ProjectCoManager.findOne({ where: { organizationId, projectId, userId }, attributes: ['id'] });
    return co !== null;
  }

  const member = await ProjectMember.findOne({ where: { organizationId, projectId, userId }, attributes: ['id'] });
  if (member) return true;
  const assigned = await Task.findOne({
    where: { organizationId, projectId, assigneeId: userId, id: { [Op.ne]: '' } },
    attributes: ['id'],
  });
  return assigned !== null;
}
