// Whether a subtask notification may name the parent task is decided from its kind and the task relationship. The wording
// of the stored message plays no part: it can hold anything a person typed, and any future phrasing.

jest.mock('../config/database', () => ({ __esModule: true, default: { transaction: jest.fn() } }));
jest.mock('../models/task.model', () => ({ Task: { findAll: jest.fn() } }));
jest.mock('../models/project.model', () => ({ Project: { findAll: jest.fn() } }));
jest.mock('../models/user.model', () => ({ User: { findAll: jest.fn() } }));
jest.mock('../models/notification.model', () => ({ Notification: { findAndCountAll: jest.fn(), count: jest.fn() } }));
jest.mock('../models/user-preference.model', () => ({ UserPreference: { findAll: jest.fn() } }));
jest.mock('../services/notification-audience', () => ({ activeInOrganization: jest.fn() }));
jest.mock('../services/notification-access', () => {
  const check = jest.fn();
  return { check, accessChecker: () => ({ check, mayReviewDesigns: async () => false }) };
});

import { Notification } from '../models/notification.model';
import { Project } from '../models/project.model';
import { Task } from '../models/task.model';
import { User } from '../models/user.model';
import { FALLBACK_MESSAGES, NOTIFICATION_TYPES, PARENT_CONTEXT_TYPES } from '../services/notification-messages';
import { listNotifications } from '../services/notification.service';

const { check } = jest.requireMock('../services/notification-access') as { check: jest.Mock };

const ORG = 'org-1';
const SUBTASK = 'subtask-1';
const PARENT = 'parent-1';
const OPEN = { readable: true, linksProject: true };
const CLOSED = { readable: false, linksProject: false };

type ParentAccess = 'open' | 'closed' | 'unverifiable';

/** One stored notification, listed for a reader who can open its task. */
async function shown(type: string, message: string, parent: ParentAccess, taskId: string = SUBTASK) {
  check.mockImplementation(async (_person: unknown, resource: { taskId: string }) => {
    if (resource.taskId !== PARENT || parent === 'open') return OPEN;
    if (parent === 'closed') return CLOSED;
    throw new Error('access lookup failed');
  });
  (Notification.findAndCountAll as unknown as jest.Mock).mockResolvedValueOnce({
    count: 1,
    rows: [
      { id: 'n1', type, title: 'Stored title', message, taskId, projectId: 'p1', actorId: 4, readAt: null, createdAt: new Date() },
    ],
  });
  const page = await listNotifications(12, 1, 20, false, { organizationId: ORG, role: 'EMPLOYEE' });
  return page.notifications[0];
}

beforeEach(() => {
  jest.clearAllMocks();
  (Notification.count as unknown as jest.Mock).mockResolvedValue(1);
  (User.findAll as unknown as jest.Mock).mockResolvedValue([{ id: 4, name: 'Rahul' }]);
  (Project.findAll as unknown as jest.Mock).mockResolvedValue([{ id: 'p1', name: 'Launch' }]);
  (Task.findAll as unknown as jest.Mock).mockResolvedValue([
    { id: SUBTASK, parentTaskId: PARENT, title: 'Draft the brief' },
  ]);
});

// However the parent might have been written into a stored message.
const NAMING_PARENT = [
  'Rahul assigned you the subtask "Draft the brief" under "Secret plan" in the "Launch" project.',
  'Task: Secret plan · Project: Launch',
  'Part of Secret plan',
  'Secret plan',
];

describe.each([...PARENT_CONTEXT_TYPES])('a %s notification on a subtask', (type) => {
  it.each(NAMING_PARENT)('never shows "%s" to a reader who cannot open the parent', async (stored) => {
    const item = await shown(type, stored, 'closed');
    expect(item).toMatchObject({ available: true, taskId: SUBTASK });
    expect(item.message).not.toContain('Secret plan');
    expect(item.message!.trim()).not.toBe('');
  });

  it('uses the safe wording when access to the parent cannot be verified', async () => {
    const item = await shown(type, 'Part of Secret plan', 'unverifiable');
    expect(item.message).not.toContain('Secret plan');
  });

  it('is shown as stored to a reader who may open the parent', async () => {
    expect((await shown(type, NAMING_PARENT[0], 'open')).message).toBe(NAMING_PARENT[0]);
  });
});

describe('the wording used without the parent', () => {
  it('words an assignment from the records it points to', async () => {
    const item = await shown('TASK_ASSIGNED', 'Task: Secret plan · Project: Launch', 'closed');
    expect(item.message).toBe('Rahul assigned you the subtask "Draft the brief" in the "Launch" project.');
    expect((Project.findAll as unknown as jest.Mock).mock.calls[0][0].where).toMatchObject({ organizationId: ORG });
  });

  it.each(['REVIEW_REQUESTED', 'DEADLINE_REMINDER'] as const)('falls back for %s', async (type) => {
    expect((await shown(type, 'Part of Secret plan', 'closed')).message).toBe(FALLBACK_MESSAGES[type]);
  });
});

describe('what people type is never read as a parent name', () => {
  const others = NOTIFICATION_TYPES.filter((type) => !(PARENT_CONTEXT_TYPES as readonly string[]).includes(type));
  const typed = [
    'Priya commented on "Draft the brief": "the file is under "Archive" now"',
    'Task: please rename this',
    'under "',
  ];

  it.each(others)('leaves a %s message as it is, whatever it contains', async (type) => {
    for (const message of typed) {
      expect((await shown(type, message, 'closed')).message).toBe(message);
    }
    // The parent is not even asked about.
    expect(check.mock.calls.some(([, resource]) => resource.taskId === PARENT)).toBe(false);
  });

  it('leaves a task with no parent alone', async () => {
    (Task.findAll as unknown as jest.Mock).mockResolvedValue([]);
    const message = 'Rahul assigned you the task "Look under "here"".';
    expect((await shown('TASK_ASSIGNED', message, 'closed', 'plain-task')).message).toBe(message);
  });
});

describe('something the reader cannot open at all', () => {
  it('is still redacted entirely, with nothing reworded from records', async () => {
    check.mockResolvedValue(CLOSED);
    (Notification.findAndCountAll as unknown as jest.Mock).mockResolvedValueOnce({
      count: 1,
      rows: [
        { id: 'n1', type: 'TASK_ASSIGNED', title: 'Subtask Assigned', message: NAMING_PARENT[0], taskId: SUBTASK, projectId: 'p1', actorId: 4, readAt: null, createdAt: new Date() },
      ],
    });
    const [item] = (await listNotifications(12, 1, 20, false, { organizationId: ORG, role: 'EMPLOYEE' })).notifications;
    expect(item).toMatchObject({ available: false, message: null, taskId: null, projectId: null, actorName: null });
    expect(JSON.stringify(item)).not.toMatch(/Secret plan|Draft the brief|Launch|Rahul/);
    expect(Project.findAll).not.toHaveBeenCalled();
  });
});
