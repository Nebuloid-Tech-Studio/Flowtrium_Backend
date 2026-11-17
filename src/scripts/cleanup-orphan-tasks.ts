import { Op } from 'sequelize';
import sequelize from '../config/database';
import { Project } from '../models/project.model';
import { Task } from '../models/task.model';
import { destroyTasksWithDependents, removeStoredFiles } from '../services/task-deletion.service';

// Removes tasks still left under projects deleted before project deletion cascaded to tasks.
// Dry run unless --apply is passed. Only tasks of soft-deleted projects are touched.
const apply = process.argv.includes('--apply');

async function main(): Promise<void> {
  try {
    await sequelize.authenticate();

    const deletedProjects = await Project.findAll({
      where: { deletedAt: { [Op.ne]: null } },
      paranoid: false,
      attributes: ['id', 'organizationId', 'name'],
    });

    if (deletedProjects.length === 0) {
      console.log('No deleted projects found. Nothing to clean up.');
      return;
    }

    for (const project of deletedProjects) {
      const tasks = await Task.findAll({
        where: { organizationId: project.organizationId, projectId: project.id },
        attributes: ['id'],
      });
      console.log(
        `${apply ? 'Removing' : 'Would remove'} ${tasks.length} task(s) under deleted project "${project.name}" (${project.id})`,
      );
      if (!apply || tasks.length === 0) continue;

      const storageKeys = await sequelize.transaction((tx) =>
        destroyTasksWithDependents(tx, project.organizationId, tasks.map((t) => t.id)),
      );
      await removeStoredFiles(project.organizationId, storageKeys);
    }

    console.log(apply ? 'Cleanup complete.' : 'Dry run only. Re-run with --apply to delete.');
  } catch (err) {
    console.error('Cleanup failed:', err);
    process.exitCode = 1;
  } finally {
    await sequelize.close();
  }
}

void main();
