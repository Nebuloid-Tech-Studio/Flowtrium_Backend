// The Projects page cards: completed and archived projects are never active, late or coming due.

import {
  lifecycleCounts,
  lifecycleOf,
  summarizeProjects,
  type SummaryProject,
} from '../services/project-summary-rules';

const TODAY = '2026-11-27';
const project = (overrides: Partial<SummaryProject> = {}): SummaryProject => ({
  status: 'ACTIVE',
  customCompleted: false,
  archived: false,
  dueDate: null,
  ...overrides,
});

describe('which tab a project belongs to', () => {
  it('treats a custom completed status like the Completed status', () => {
    expect(lifecycleOf(project({ status: 'COMPLETED' }))).toBe('completed');
    expect(lifecycleOf(project({ status: 'ACTIVE', customCompleted: true }))).toBe('completed');
  });

  it('keeps active, on hold, delayed, draft and overdue projects ongoing', () => {
    for (const status of ['ACTIVE', 'ON_HOLD', 'DELAYED', 'DRAFT', '']) {
      expect(lifecycleOf(project({ status, dueDate: '2020-01-01' }))).toBe('ongoing');
    }
  });

  it('lists an archived project as archived, even when it was completed', () => {
    expect(lifecycleOf(project({ status: 'COMPLETED', archived: true }))).toBe('archived');
    expect(lifecycleOf(project({ status: 'ARCHIVED' }))).toBe('archived');
  });

  it('counts every project in exactly one tab', () => {
    expect(
      lifecycleCounts([
        project(),
        project({ status: 'ON_HOLD' }),
        project({ customCompleted: true }),
        project({ archived: true, customCompleted: true }),
      ]),
    ).toEqual({ ongoing: 2, completed: 1, archived: 1 });
  });
});

describe('project summary counts', () => {
  it('counts a deadline as late only after its day, and as upcoming for the next seven days', () => {
    const counts = summarizeProjects(
      [
        project({ dueDate: '2026-11-26' }),
        project({ dueDate: TODAY }),
        project({ dueDate: '2026-12-04' }),
        project({ dueDate: '2026-12-05' }),
      ],
      TODAY,
    );
    expect(counts).toEqual({ activeProjects: 4, delayedProjects: 1, upcomingDeadlines: 2 });
  });

  it('counts a project marked delayed, whatever its date', () => {
    expect(summarizeProjects([project({ status: 'DELAYED' })], TODAY)).toEqual({
      activeProjects: 0,
      delayedProjects: 1,
      upcomingDeadlines: 0,
    });
  });

  it('leaves completed and archived projects out of every count', () => {
    const finished = [
      project({ status: 'COMPLETED', dueDate: '2026-01-01' }),
      project({ status: 'COMPLETED', dueDate: TODAY }),
      project({ customCompleted: true, dueDate: '2026-01-01' }),
      project({ archived: true, dueDate: '2026-01-01' }),
      project({ status: 'ARCHIVED', dueDate: TODAY }),
    ];
    expect(summarizeProjects(finished, TODAY)).toEqual({
      activeProjects: 0,
      delayedProjects: 0,
      upcomingDeadlines: 0,
    });
  });
});
