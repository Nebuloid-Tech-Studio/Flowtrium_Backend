/**
 * What counts as an outstanding review obligation, and how it is timed against the task deadline. Pure, so the rules
 * are testable without a database.
 *
 * A task review and a design approval are different decisions, each with its own record. A task awaiting review and a
 * design awaiting approval are therefore two obligations, even when they belong to the same task. An obligation is
 * identified by its kind and its record id, so the same decision can never be counted twice.
 *
 * Deadlines here are the task's deadline. Approvals have no deadline of their own.
 */

export type ObligationKind = 'TASK' | 'DESIGN';

/** How the task deadline relates to the organization's today. Null deadlines are never urgent. */
export type DeadlineTiming = 'OVERDUE' | 'DUE_TODAY' | 'LATER' | 'NONE';

export interface Obligation {
  kind: ObligationKind;
  /** The task id for a task review, the design id for a design approval. */
  id: string;
  taskId: string;
  /** The task's title, or the design's name, for the screens that list it. */
  title?: string;
  /** The title of the task the obligation belongs to (for a design, the task it is part of). */
  taskTitle?: string;
  projectId?: string | null;
  /** The parent task of a subtask, or null for a top-level task. */
  parentTaskId?: string | null;
  /** The task deadline as YYYY-MM-DD, or null. */
  deadline: string | null;
}

export interface ObligationCounts {
  total: number;
  overdue: number;
  dueToday: number;
}

/** A deadline compared with today, as plain calendar dates (YYYY-MM-DD compare correctly as text). */
export function timingOf(deadline: string | null | undefined, today: string): DeadlineTiming {
  if (!deadline) return 'NONE';
  const day = deadline.slice(0, 10);
  if (day < today) return 'OVERDUE';
  if (day === today) return 'DUE_TODAY';
  return 'LATER';
}

/** The stable key of one obligation. A task review and a design approval never share a key. */
export function obligationKey(obligation: Pick<Obligation, 'kind' | 'id'>): string {
  return `${obligation.kind}:${obligation.id}`;
}

/** Distinct obligations, keeping the first of each key. */
export function distinctObligations(obligations: Obligation[]): Obligation[] {
  const seen = new Map<string, Obligation>();
  for (const obligation of obligations) {
    const key = obligationKey(obligation);
    if (!seen.has(key)) seen.set(key, obligation);
  }
  return [...seen.values()];
}

/** Total, overdue and due-today counts of a list, after removing duplicates. */
export function countObligations(obligations: Obligation[], today: string): ObligationCounts {
  const distinct = distinctObligations(obligations);
  let overdue = 0;
  let dueToday = 0;
  for (const obligation of distinct) {
    const timing = timingOf(obligation.deadline, today);
    if (timing === 'OVERDUE') overdue += 1;
    if (timing === 'DUE_TODAY') dueToday += 1;
  }
  return { total: distinct.length, overdue, dueToday };
}

/**
 * The sidebar's single number: every distinct obligation of both kinds. A task and a design are both counted, because
 * each is a separate decision for this viewer.
 */
export function combinedTotal(taskReviews: Obligation[], designApprovals: Obligation[]): number {
  return distinctObligations([...taskReviews, ...designApprovals]).length;
}

/** Most urgent first: overdue, then due today, then later, then undated; older deadlines first within a group. */
export function urgencyRank(deadline: string | null, today: string): [number, string] {
  const timing = timingOf(deadline, today);
  const group = timing === 'OVERDUE' ? 0 : timing === 'DUE_TODAY' ? 1 : timing === 'LATER' ? 2 : 3;
  return [group, deadline ? deadline.slice(0, 10) : '9999-12-31'];
}

const KIND_ORDER: Record<ObligationKind, number> = { TASK: 0, DESIGN: 1 };

/**
 * Distinct obligations, most urgent first (urgencyRank). Ties are broken by kind, then by record id, so the same answer
 * always comes out in the same order. Nothing here creates a deadline: an approval has none of its own.
 */
export function orderObligations(obligations: Obligation[], today: string): Obligation[] {
  return distinctObligations(obligations).sort((a, b) => {
    const [groupA, dayA] = urgencyRank(a.deadline, today);
    const [groupB, dayB] = urgencyRank(b.deadline, today);
    return (
      groupA - groupB ||
      dayA.localeCompare(dayB) ||
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
      a.id.localeCompare(b.id)
    );
  });
}
