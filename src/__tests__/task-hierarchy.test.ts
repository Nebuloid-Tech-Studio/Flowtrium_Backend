// How the task list groups parents with their subtasks, so pages never split a family.

import { buildTaskFamilies, type HierarchyTask } from '../services/task-hierarchy';

const task = (id: string, parentTaskId: string | null = null, deadline: string | null = null, day = 1): HierarchyTask => ({
  id,
  parentTaskId,
  deadline,
  createdAt: new Date(Date.UTC(2026, 10, day)),
});

describe('task families', () => {
  it('lists every matching subtask under its parent, once, however many there are', () => {
    const subtasks = Array.from({ length: 40 }, (_, i) => task(`s${i}`, 'p', '2030-01-01', 1));
    const families = buildTaskFamilies([...subtasks, task('p')], [], 'ASC');
    expect(families).toHaveLength(1);
    expect(families[0]).toMatchObject({ rootId: 'p', isContext: false });
    expect(new Set(families[0].childIds).size).toBe(40);
  });

  it('brings in an openable parent for context when only its subtask matches', () => {
    expect(buildTaskFamilies([task('s', 'p')], [task('p')], 'ASC')).toEqual([
      { rootId: 'p', isContext: true, childIds: ['s'] },
    ]);
  });

  it('lists a subtask alone when its parent may not be opened, using nothing about the parent', () => {
    expect(buildTaskFamilies([task('s', 'hidden')], [], 'ASC')).toEqual([
      { rootId: 's', isContext: false, childIds: [] },
    ]);
  });

  it('counts a parent that matches as itself even when it is also offered for context', () => {
    expect(buildTaskFamilies([task('p'), task('s', 'p')], [task('p')], 'ASC')).toEqual([
      { rootId: 'p', isContext: false, childIds: ['s'] },
    ]);
  });

  it('leaves out a context parent with no matching subtask', () => {
    expect(buildTaskFamilies([], [task('p')], 'ASC')).toEqual([]);
  });

  it("orders families by the parent's deadline and subtasks by their own, as the database would", () => {
    const rows = [
      task('late', null, '2030-02-01'),
      task('none', null, null),
      task('soon', null, '2030-01-01'),
      task('b', 'soon', '2030-03-01'),
      task('a', 'soon', '2030-01-15'),
    ];
    const ascending = buildTaskFamilies(rows, [], 'ASC');
    expect(ascending.map((f) => f.rootId)).toEqual(['soon', 'late', 'none']);
    expect(ascending[0].childIds).toEqual(['a', 'b']);
    expect(buildTaskFamilies(rows, [], 'DESC').map((f) => f.rootId)).toEqual(['none', 'late', 'soon']);
  });

  it('puts the newest first when deadlines are equal', () => {
    const families = buildTaskFamilies([task('old', null, null, 1), task('new', null, null, 2)], [], 'ASC');
    expect(families.map((f) => f.rootId)).toEqual(['new', 'old']);
  });
});
