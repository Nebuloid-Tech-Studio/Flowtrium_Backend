/**
 * Shared task/subtask/project progress computation.
 *
 * The application persists a single `progress` integer on tasks, but most
 * workflows only ever set it to 0 (pending) or 100 (completed), which produces
 * unhelpful all-or-nothing progress bars. The real signal lives in subtask
 * completion, so all progress shown across the app should be derived from a
 * single, consistent unit model:
 *
 * - A task WITH subtasks is NOT itself a unit. Its completion units are its
 *   subtasks; the task's progress is (completed subtasks / subtask count).
 * - A task WITHOUT subtasks is a single leaf unit. It counts as complete when
 *   its status is a completed status or its stored progress reached 100.
 *
 * This avoids double-counting a task plus all of its subtasks.
 */

export interface TaskProgressInput {
  subtaskCount: number;
  completedSubtasks: number;
  progress: number;
  isCompleted: boolean;
}

export interface TaskUnitRow {
  subtaskCount: number;
  completedSubtasks: number;
  progress: number;
  isCompleted: boolean;
}

export function clampPercent(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function effectiveTaskProgress(input: TaskProgressInput): number {
  if (input.isCompleted) {
    return 100;
  }
  if (input.subtaskCount > 0) {
    return clampPercent((input.completedSubtasks / input.subtaskCount) * 100);
  }
  return clampPercent(input.progress || 0);
}

export function effectiveSubtaskProgress(progress: number, isCompleted: boolean): number {
  if (isCompleted) {
    return 100;
  }
  return clampPercent(progress || 0);
}

/**
 * Number of completion units contributed by one top-level task row.
 * Subtasks are counted through their parent, never as standalone rows.
 */
export function unitTotalsFromTask(row: TaskUnitRow): { total: number; completed: number } {
  if (row.subtaskCount > 0) {
    return {
      total: row.subtaskCount,
      completed: Math.min(row.completedSubtasks, row.subtaskCount),
    };
  }
  const done = row.isCompleted || row.progress >= 100;
  return { total: 1, completed: done ? 1 : 0 };
}

export function progressFromUnits(units: Array<{ total: number; completed: number }>): number {
  const total = units.reduce((sum, unit) => sum + unit.total, 0);
  if (total === 0) {
    return 0;
  }
  const completed = units.reduce((sum, unit) => sum + unit.completed, 0);
  return clampPercent((completed / total) * 100);
}

/** Overall completion rate across a set of unit totals (0-100). */
export function completionRateFromUnits(units: Array<{ total: number; completed: number }>): number {
  return progressFromUnits(units);
}