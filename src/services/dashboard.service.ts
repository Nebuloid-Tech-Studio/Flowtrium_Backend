import { User } from '../models/user.model';
import { Project } from '../models/project.model';

export async function getSummary() {
  const totalUsers = await User.count();
  const totalProjects = await Project.count();

  return {
    totalUsers,
    totalProjects,
    activeTasks: 0,
    pendingApprovals: 0,
  };
}
