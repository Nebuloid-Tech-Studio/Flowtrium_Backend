/**
 * How the task list counts and labels work. Counted over every task the viewer's filters match, not one page. A task
 * returned by review is stored as Assigned but shown, counted and filtered as Revision Required. Pure, so testable.
 */
export const REVISION_KEY = 'REVISION_REQUIRED';
const REVISION_NAME = 'revision required';

export interface CountedTask {
  id: string;
  /** YYYY-MM-DD */
  deadline: string | null;
  status: { id: string; name: string; color: string; isCompleted: boolean; sortOrder: number };
}

export interface StatusFilterCount {
  /** A status id, or REVISION_KEY for work waiting for a revision. */
  id: string;
  name: string;
  color: string;
  completed: boolean;
  count: number;
}

export interface TaskListCounts {
  total: number;
  ongoing: number;
  completed: number;
  /** Unfinished work past its deadline. Completed work is never overdue. */
  overdue: number;
  statuses: StatusFilterCount[];
}

export function needsRevision(task: CountedTask, returned: ReadonlySet<string>): boolean {
  return !task.status.isCompleted && (returned.has(task.id) || task.status.name.trim().toLowerCase() === REVISION_NAME);
}

export function countTasks(tasks: CountedTask[], returned: ReadonlySet<string>, today: string): TaskListCounts {
  const statuses = new Map<string, StatusFilterCount & { order: number }>();
  let completed = 0;
  let overdue = 0;
  for (const task of tasks) {
    const done = task.status.isCompleted;
    if (done) completed += 1;
    else if (task.deadline && task.deadline.slice(0, 10) < today) overdue += 1;

    const revision = needsRevision(task, returned);
    const key = revision ? REVISION_KEY : task.status.id;
    const entry = statuses.get(key) ?? {
      id: key,
      name: revision ? 'Revision Required' : task.status.name,
      color: revision ? '#F59E0B' : task.status.color,
      completed: done,
      count: 0,
      order: revision ? Number.MAX_SAFE_INTEGER : task.status.sortOrder,
    };
    entry.count += 1;
    statuses.set(key, entry);
  }
  return {
    total: tasks.length,
    ongoing: tasks.length - completed,
    completed,
    overdue,
    statuses: [...statuses.values()].sort((a, b) => a.order - b.order).map(({ order: _order, ...status }) => status),
  };
}

/** Whether work finished after its deadline day. `finishedOn` and `deadline` are YYYY-MM-DD. */
export function finishedLate(finishedOn: string, deadline: string | null): boolean {
  return !!deadline && finishedOn > deadline.slice(0, 10);
}
