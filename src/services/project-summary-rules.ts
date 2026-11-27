/** How the Projects page cards count projects. Pure, so the rules are testable. */

export interface SummaryProject {
  status: string;
  /** The project has a custom status that is marked completed. */
  customCompleted: boolean;
  archived: boolean;
  /** The deadline, or the end date when there is no deadline, as YYYY-MM-DD. */
  dueDate: string | null;
}

export interface ProjectCounts {
  activeProjects: number;
  delayedProjects: number;
  upcomingDeadlines: number;
}

export const UPCOMING_DAYS = 7;

export function isFinished(project: Pick<SummaryProject, 'status' | 'customCompleted'>): boolean {
  return project.status === 'COMPLETED' || project.customCompleted;
}

export function isArchived(project: Pick<SummaryProject, 'status' | 'archived'>): boolean {
  return project.archived || project.status === 'ARCHIVED';
}

export type ProjectLifecycle = 'ongoing' | 'completed' | 'archived';

export const PROJECT_LIFECYCLES: ProjectLifecycle[] = ['ongoing', 'completed', 'archived'];

type Classified = Pick<SummaryProject, 'status' | 'customCompleted' | 'archived'>;

/** The one tab a project belongs to. An archived project is listed as archived, even if it was completed first. */
export function lifecycleOf(project: Classified): ProjectLifecycle {
  if (isArchived(project)) return 'archived';
  return isFinished(project) ? 'completed' : 'ongoing';
}

export function lifecycleCounts(projects: Classified[]): Record<ProjectLifecycle, number> {
  const counts = { ongoing: 0, completed: 0, archived: 0 };
  for (const project of projects) counts[lifecycleOf(project)] += 1;
  return counts;
}

const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** Completed and archived projects are never active, late or coming due. `today` is YYYY-MM-DD. */
export function summarizeProjects(projects: SummaryProject[], today: string): ProjectCounts {
  const open = projects.filter((p) => !isArchived(p) && !isFinished(p));
  const daysLeft = (p: SummaryProject) => (p.dueDate ? daysBetween(today, p.dueDate.slice(0, 10)) : null);
  return {
    activeProjects: open.filter((p) => p.status === 'ACTIVE').length,
    delayedProjects: open.filter((p) => {
      const days = daysLeft(p);
      return p.status === 'DELAYED' || (days !== null && days < 0);
    }).length,
    upcomingDeadlines: open.filter((p) => {
      const days = daysLeft(p);
      return days !== null && days >= 0 && days <= UPCOMING_DAYS;
    }).length,
  };
}
