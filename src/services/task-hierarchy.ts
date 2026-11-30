/**
 * Groups the task list into families: a parent task and the subtasks of it that match. Pages are made of whole families,
 * so a parent and its subtasks are never split. Pure, so the rules are testable.
 *
 * Only tasks the viewer may open are passed in. A matching subtask whose parent they may open is listed under it, even
 * when the parent itself does not match (it is then there for context). When they may not open the parent, the subtask
 * stands alone and nothing about the parent is used.
 */
export interface HierarchyTask {
  id: string;
  parentTaskId: string | null;
  /** YYYY-MM-DD */
  deadline: string | null;
  createdAt: Date;
}

export interface TaskFamily {
  /** The parent task, or a subtask that stands alone. */
  rootId: string;
  /** The parent is listed only because a subtask of it matches. */
  isContext: boolean;
  childIds: string[];
  /** Of those, the ones shown although they belong to the other tab. They are not counted in this one. */
  outsideTabIds: string[];
}

export type DeadlineOrder = 'ASC' | 'DESC';

/** The list's order, as the database applies it: by deadline (none is last when ascending, first when descending), newest first. */
export function compareTasks(order: DeadlineOrder) {
  return (a: HierarchyTask, b: HierarchyTask): number => {
    if (a.deadline !== b.deadline) {
      const nullsLast = order === 'ASC' ? 1 : -1;
      if (a.deadline === null) return nullsLast;
      if (b.deadline === null) return -nullsLast;
      return (a.deadline < b.deadline ? -1 : 1) * (order === 'ASC' ? 1 : -1);
    }
    return b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id);
  };
}

/**
 * `matched` are the viewer's tasks and subtasks that match the filters. `contextParents` are parents of listed subtasks
 * that the viewer may open. `outsideTab` are completed subtasks of ongoing parents, shown with their parent in Ongoing;
 * each must have its parent among the other two. Families are ordered by the parent's own deadline; subtasks within one
 * by theirs.
 */
export function buildTaskFamilies(
  matched: HierarchyTask[],
  contextParents: HierarchyTask[],
  order: DeadlineOrder,
  outsideTab: HierarchyTask[] = [],
): TaskFamily[] {
  const compare = compareTasks(order);
  const parents = new Map<string, { task: HierarchyTask; isContext: boolean }>();
  for (const task of matched) {
    if (!task.parentTaskId) parents.set(task.id, { task, isContext: false });
  }
  for (const task of contextParents) {
    if (!parents.has(task.id)) parents.set(task.id, { task, isContext: true });
  }

  const children = new Map<string, HierarchyTask[]>();
  const alone: HierarchyTask[] = [];
  for (const task of matched) {
    if (!task.parentTaskId) continue;
    if (!parents.has(task.parentTaskId)) alone.push(task);
    else children.set(task.parentTaskId, [...(children.get(task.parentTaskId) ?? []), task]);
  }

  const outside = new Set<string>();
  for (const task of outsideTab) {
    // Never alone: without its parent it belongs only to its own tab.
    if (!task.parentTaskId || !parents.has(task.parentTaskId)) continue;
    outside.add(task.id);
    children.set(task.parentTaskId, [...(children.get(task.parentTaskId) ?? []), task]);
  }

  const roots = [
    ...[...parents.values()]
      // A context parent with no matching subtask has no reason to be listed.
      .filter(({ task, isContext }) => !isContext || children.has(task.id)),
    ...alone.map((task) => ({ task, isContext: false })),
  ];
  return roots
    .sort((a, b) => compare(a.task, b.task))
    .map(({ task, isContext }) => {
      const childIds = (children.get(task.id) ?? []).sort(compare).map((child) => child.id);
      return { rootId: task.id, isContext, childIds, outsideTabIds: childIds.filter((id) => outside.has(id)) };
    });
}
