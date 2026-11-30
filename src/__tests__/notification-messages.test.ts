// The wording of every notification. The table is checked against the list of types and the list of builders, so a new
// type or builder without a case here fails.

import { reminderKey, reminderKeyFor, reminderText } from '../services/deadline-reminder-rules';
import {
  FALLBACK_MESSAGES,
  MAX_EXCERPT_LENGTH,
  MAX_MESSAGE_LENGTH,
  NOTIFICATION_TYPES,
  SAFE_NOTICES,
  compose,
  excerpt,
  fallbackMessage,
  formatDay,
  matchSafeNotice,
  mayStoreParentName,
  messageWithoutParent,
  type Notice,
  type NotificationType,
} from '../services/notification-messages';

type Builder = keyof typeof compose;

const actor = 'Rahul';
const project = 'Website Redesign';
const task = 'Homepage Design';

interface Case {
  builder: Builder | 'reminder';
  type: NotificationType;
  full: () => Notice;
  /** The same event with every optional detail missing. */
  bare: () => Notice;
  title: string;
  message: string;
}

const none = { actor: null, project: undefined, task: '  ' };

const CASES: Case[] = [
  {
    builder: 'taskAssigned', type: 'TASK_ASSIGNED', title: 'Task Assigned',
    full: () => compose.taskAssigned({ actor, task, project }),
    bare: () => compose.taskAssigned(none),
    message: 'Rahul assigned you the task "Homepage Design" in the "Website Redesign" project.',
  },
  {
    builder: 'subtaskAssigned', type: 'TASK_ASSIGNED', title: 'Subtask Assigned',
    full: () => compose.subtaskAssigned({ actor, subtask: 'Banner Design', parent: task, project: null }),
    bare: () => compose.subtaskAssigned({ ...none, subtask: null, parent: undefined }),
    message: 'Rahul assigned you the subtask "Banner Design" under "Homepage Design".',
  },
  {
    builder: 'assignmentRemoved', type: 'TASK_UPDATED', title: 'Assignment Removed',
    full: () => compose.assignmentRemoved({ actor, task, project }),
    bare: () => compose.assignmentRemoved(none),
    message: 'Rahul removed your assignment to the task "Homepage Design" in the "Website Redesign" project.',
  },
  {
    builder: 'reviewRequested', type: 'REVIEW_REQUESTED', title: 'Review Requested',
    full: () => compose.reviewRequested({ actor: 'Priya', task, project: null, designs: 2 }),
    bare: () => compose.reviewRequested(none),
    message: 'Priya submitted "Homepage Design" for your review. 2 designs submitted.',
  },
  {
    builder: 'taskDecision', type: 'TASK_REJECTED', title: 'Revision Required',
    full: () => compose.taskDecision({ actor, task, project: null, decision: 'REJECTED', feedback: 'Fix the header' }),
    bare: () => compose.taskDecision({ ...none, decision: 'REJECTED' }),
    message: 'Rahul requested changes to "Homepage Design". Feedback: "Fix the header"',
  },
  {
    builder: 'taskDecision', type: 'TASK_APPROVED', title: 'Task Approved',
    full: () => compose.taskDecision({ actor, task, project, decision: 'APPROVED' }),
    bare: () => compose.taskDecision({ ...none, decision: 'APPROVED' }),
    message: 'Rahul approved "Homepage Design" in the "Website Redesign" project. It is now complete.',
  },
  {
    builder: 'taskDecision', type: 'TASK_REOPENED', title: 'Task Reopened',
    full: () => compose.taskDecision({ actor, task, project: null, decision: 'REOPENED', feedback: 'New copy' }),
    bare: () => compose.taskDecision({ ...none, decision: 'REOPENED' }),
    message: 'Rahul reopened "Homepage Design" for more work. Reason: "New copy"',
  },
  {
    builder: 'comment', type: 'COMMENT_ADDED', title: 'New Comment',
    full: () => compose.comment({ actor: 'Priya', task, comment: 'Please update the typography.' }),
    bare: () => compose.comment({ ...none, comment: '' }),
    message: 'Priya commented on "Homepage Design": "Please update the typography."',
  },
  {
    builder: 'mention', type: 'MENTION', title: 'You Were Mentioned',
    full: () => compose.mention({ actor: 'Priya', task, comment: '@Asha look' }),
    bare: () => compose.mention({ ...none, comment: null }),
    message: 'Priya mentioned you in a comment on "Homepage Design": "@Asha look"',
  },
  {
    builder: 'designComment', type: 'DESIGN_COMMENT', title: 'New Design Comment',
    full: () => compose.designComment({ actor: 'Priya', task }),
    bare: () => compose.designComment(none),
    message: 'Priya added a comment on a design in "Homepage Design". Open it to read the comment.',
  },
  {
    builder: 'designDecision', type: 'DESIGN_DECISION', title: 'Changes Requested',
    full: () => compose.designDecision({ actor, design: 'Homepage Banner', task, status: 'CHANGES_REQUESTED', yours: true }),
    bare: () => compose.designDecision({ ...none, design: null, status: 'CHANGES_REQUESTED', yours: true }),
    message: 'Rahul requested changes to your design "Homepage Banner" on "Homepage Design".',
  },
  {
    builder: 'designCopiedToParent', type: 'TASK_UPDATED', title: 'Design Copied',
    full: () => compose.designCopiedToParent({ actor, parent: task }),
    bare: () => compose.designCopiedToParent({ actor: null, parent: null }),
    message: 'Rahul copied an approved subtask design into "Homepage Design".',
  },
  {
    builder: 'designCopiedFromSubtask', type: 'TASK_UPDATED', title: 'Design Copied',
    full: () => compose.designCopiedFromSubtask({ actor, subtask: 'Banner Design' }),
    bare: () => compose.designCopiedFromSubtask({ actor: null, subtask: null }),
    message: 'Rahul copied your approved design from "Banner Design" into its parent task.',
  },
  {
    builder: 'taskChanged', type: 'TASK_UPDATED', title: 'Deadline Changed',
    full: () => compose.taskChanged({ actor, task, project, changes: [{ field: 'deadline', from: '2 December 2026', to: '5 December 2026' }] }),
    bare: () => compose.taskChanged({ ...none, changes: [{ field: 'deadline', from: null, to: null }] }),
    message: 'Rahul changed the deadline for "Homepage Design" from 2 December 2026 to 5 December 2026.',
  },
  {
    builder: 'taskDeleted', type: 'TASK_UPDATED', title: 'Task Deleted',
    full: () => compose.taskDeleted({ actor, task, project }),
    bare: () => compose.taskDeleted(none),
    message: 'Rahul deleted the task "Homepage Design" from the "Website Redesign" project.',
  },
  {
    builder: 'addedToProject', type: 'ADDED_TO_PROJECT', title: 'Added to Project',
    full: () => compose.addedToProject({ actor, project }),
    bare: () => compose.addedToProject(none),
    message: 'Rahul added you to the "Website Redesign" project.',
  },
  {
    builder: 'projectCreated', type: 'ADDED_TO_PROJECT', title: 'Project Assigned',
    full: () => compose.projectCreated({ actor, project }),
    bare: () => compose.projectCreated(none),
    message: 'Rahul created the "Website Redesign" project and made you its manager.',
  },
  {
    builder: 'managerAssigned', type: 'PROJECT_UPDATED', title: 'Project Manager Changed',
    full: () => compose.managerAssigned({ actor, project }),
    bare: () => compose.managerAssigned(none),
    message: 'Rahul made you the manager of the "Website Redesign" project.',
  },
  {
    builder: 'managerReplaced', type: 'PROJECT_UPDATED', title: 'Project Manager Changed',
    full: () => compose.managerReplaced({ actor, project }),
    bare: () => compose.managerReplaced(none),
    message: 'Rahul replaced you as the manager of the "Website Redesign" project.',
  },
  {
    builder: 'coManagerAdded', type: 'PROJECT_UPDATED', title: 'Co-manager Added',
    full: () => compose.coManagerAdded({ actor, project }),
    bare: () => compose.coManagerAdded(none),
    message: 'Rahul made you a co-manager of the "Website Redesign" project.',
  },
  {
    builder: 'coManagerChanged', type: 'PROJECT_UPDATED', title: 'Co-manager Permissions Changed',
    full: () => compose.coManagerChanged({ actor, project, turnedOn: ['approving work'], turnedOff: ['editing tasks', 'adding employees'] }),
    bare: () => compose.coManagerChanged({ ...none, turnedOn: [], turnedOff: [] }),
    message: 'Rahul changed your co-manager permissions on the "Website Redesign" project. Turned on: approving work. Turned off: editing tasks and adding employees.',
  },
  {
    builder: 'coManagerRemoved', type: 'PROJECT_UPDATED', title: 'Co-manager Removed',
    full: () => compose.coManagerRemoved({ actor, project }),
    bare: () => compose.coManagerRemoved(none),
    message: 'Rahul removed you as a co-manager of the "Website Redesign" project.',
  },
  {
    builder: 'removedFromProject', type: 'PROJECT_UPDATED', title: 'Removed from Project',
    full: () => compose.removedFromProject({ actor, project }),
    bare: () => compose.removedFromProject(none),
    message: 'Rahul removed you from the "Website Redesign" project.',
  },
  {
    builder: 'deletionRequested', type: 'PROJECT_UPDATED', title: 'Project Deletion Requested',
    full: () => compose.deletionRequested({ actor, project }),
    bare: () => compose.deletionRequested(none),
    message: 'Rahul asked for the "Website Redesign" project to be deleted. It is waiting for your decision.',
  },
  {
    builder: 'deletionRejected', type: 'PROJECT_UPDATED', title: 'Project Deletion Rejected',
    full: () => compose.deletionRejected({ actor, project }),
    bare: () => compose.deletionRejected(none),
    message: 'Rahul rejected the request to delete the "Website Redesign" project. The project is kept.',
  },
  {
    builder: 'projectChanged', type: 'PROJECT_UPDATED', title: 'Project Completed',
    full: () => compose.projectChanged({ actor, project, event: 'completed', changes: [], otherFields: [] }),
    bare: () => compose.projectChanged({ ...none, changes: [], otherFields: [] }),
    message: 'Rahul marked the "Website Redesign" project as completed.',
  },
  {
    builder: 'fileOnTask', type: 'FILE_SHARED', title: 'File Shared',
    full: () => compose.fileOnTask({ actor, file: 'brief.pdf', task, project: null }),
    bare: () => compose.fileOnTask({ ...none, file: null }),
    message: 'Rahul shared the file "brief.pdf" on "Homepage Design".',
  },
  {
    builder: 'fileOnProject', type: 'FILE_SHARED', title: 'File Shared',
    full: () => compose.fileOnProject({ actor, file: 'brief.pdf', project }),
    bare: () => compose.fileOnProject({ ...none, file: null }),
    message: 'Rahul shared the file "brief.pdf" in the "Website Redesign" project.',
  },
  {
    builder: 'reminder', type: 'DEADLINE_REMINDER', title: 'Task Overdue',
    full: () => reminderText(task, '2026-11-28', 'OVERDUE'),
    bare: () => reminderText('', '2026-11-28', 'OVERDUE', { parent: null }),
    message: 'Your task "Homepage Design" is overdue. It was due on 28 November 2026.',
  },
];

function expectMeaningful({ title, message }: Notice) {
  expect(title.trim()).not.toBe('');
  expect(message.trim()).not.toBe('');
  expect(message).not.toBe(title);
  expect(message).not.toMatch(/undefined|\bnull\b|NaN|\[object/);
  expect(message).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-|\b[A-Z]{2,}_[A-Z_]+\b/);
  expect(message.length).toBeLessThanOrEqual(MAX_MESSAGE_LENGTH);
}

describe('every notification has a message', () => {
  it('has a case for every type and every builder', () => {
    expect([...new Set(CASES.map((c) => c.type))].sort()).toEqual([...NOTIFICATION_TYPES].sort());
    const covered = new Set(CASES.map((c) => c.builder));
    expect(Object.keys(compose).filter((builder) => !covered.has(builder as Builder))).toEqual([]);
  });

  it.each(CASES.map((c) => [c.builder, c.type, c] as const))('%s (%s) says what happened', (_b, _t, entry) => {
    expect(entry.full()).toEqual({ title: entry.title, message: entry.message });
    expectMeaningful(entry.full());
  });

  it.each(CASES.map((c) => [c.builder, c.type, c] as const))('%s (%s) copes with missing details', (_b, _t, entry) => {
    expectMeaningful(entry.bare());
  });

  it.each([...NOTIFICATION_TYPES])('%s has a fallback for a stored record without a message', (type) => {
    expectMeaningful({ title: 'Stored title', message: FALLBACK_MESSAGES[type] });
    expect(fallbackMessage(type)).toBe(FALLBACK_MESSAGES[type]);
    // Nothing is invented: no person, date or item is named.
    expect(FALLBACK_MESSAGES[type]).not.toMatch(/"|\d/);
  });

  it('has a fallback for a type it does not know', () => {
    expect(fallbackMessage('SOMETHING_OLD').trim()).not.toBe('');
  });
});

describe('details in a message', () => {
  it('gives previous and new values for each change', () => {
    const changed = compose.taskChanged({
      actor, task, project, subtask: true,
      changes: [
        { field: 'priority', from: 'Medium', to: 'High' },
        { field: 'status', from: 'Assigned', to: 'In Progress' },
        { field: 'deadline', from: '2 December 2026', to: null },
      ],
    });
    expect(changed).toEqual({
      title: 'Subtask Updated',
      message: 'Rahul changed the priority for "Homepage Design" from Medium to High. The status changed from Assigned to In Progress. The deadline was removed (it was 2 December 2026).',
    });
    expect(compose.taskChanged({ actor, task, project, changes: [{ field: 'priority', from: 'Medium', to: 'High' }] }).title).toBe('Priority Changed');
    expect(compose.taskChanged({ actor, task, project, outcome: 'completed', changes: [] })).toEqual({
      title: 'Task Completed',
      message: 'Rahul marked "Homepage Design" as complete in the "Website Redesign" project.',
    });
  });

  it('says what a project edit changed', () => {
    expect(
      compose.projectChanged({ actor, project, changes: [{ field: 'deadline', from: null, to: '3 March 2030' }], otherFields: [] }),
    ).toEqual({ title: 'Project Deadline Changed', message: 'Rahul set the deadline of the "Website Redesign" project to 3 March 2030.' });
    expect(compose.projectChanged({ actor, project, changes: [], otherFields: ['name', 'description'] }).message).toBe(
      'Rahul updated the "Website Redesign" project. Changed: name and description.',
    );
  });

  it('tells a resubmission and a final approval apart from a first submission', () => {
    expect(compose.reviewRequested({ actor, task, project, resubmitted: true }).title).toBe('Resubmitted for Review');
    expect(compose.reviewRequested({ actor, task, project, finalStage: true }).message).toContain('waiting for your final approval');
    expect(compose.reviewRequested({ actor, task: 'Banner', project, parent: task }).message).toContain('"Banner" under "Homepage Design"');
  });

  it('keeps excerpts and long messages bounded, without splitting characters', () => {
    const long = '😀'.repeat(2000);
    const cut = excerpt(`  line one\n\nline two ${long}`)!;
    expect(Array.from(cut).length).toBeLessThanOrEqual(MAX_EXCERPT_LENGTH);
    expect(cut.startsWith('line one line two')).toBe(true);
    expect(cut.endsWith('…')).toBe(true);
    expect(cut).not.toMatch(/\uD83D(?!\uDE00)/);
    expect(Array.from(compose.comment({ actor, task: 'x'.repeat(5000), comment: long }).message).length).toBeLessThanOrEqual(MAX_MESSAGE_LENGTH);
  });

  it('passes text through unchanged: it is shown as text, never as markup', () => {
    expect(compose.comment({ actor, task, comment: '<img src=x onerror=alert(1)>' }).message).toContain('<img src=x onerror=alert(1)>');
  });

  it('formats dates and rejects what is not one', () => {
    expect(formatDay('2026-12-02')).toBe('2 December 2026');
    for (const bad of [null, undefined, '', 'soon', '2026-13-01']) expect(formatDay(bad)).toBeNull();
  });

  it('re-checks the parent for every kind that can be worded with one', () => {
    // The three builders that take a parent and are stored against the subtask itself.
    for (const type of ['TASK_ASSIGNED', 'REVIEW_REQUESTED', 'DEADLINE_REMINDER']) {
      expect(mayStoreParentName(type)).toBe(true);
    }
    for (const type of ['COMMENT_ADDED', 'MENTION', 'DESIGN_DECISION', 'TASK_UPDATED', 'FILE_SHARED']) {
      expect(mayStoreParentName(type)).toBe(false);
    }
  });

  it('words a notification without its parent from records, never from the stored text', () => {
    const facts = { actor, subtask: 'Banner Design', project };
    expect(messageWithoutParent('TASK_ASSIGNED', facts)).toBe(
      'Rahul assigned you the subtask "Banner Design" in the "Website Redesign" project.',
    );
    for (const type of ['REVIEW_REQUESTED', 'DEADLINE_REMINDER'] as const) {
      expect(messageWithoutParent(type, facts)).toBe(FALLBACK_MESSAGES[type]);
    }
  });
});

describe('safe notices', () => {
  it.each(Object.entries(SAFE_NOTICES))('%s names nothing and nobody', (_key, safe) => {
    expectMeaningful(safe);
    expect(`${safe.title} ${safe.message}`).not.toContain('"');
  });

  it('are recognised only with their fixed message, or by their earlier title', () => {
    const safe = SAFE_NOTICES.taskDeleted;
    expect(matchSafeNotice(safe.title, safe.message)).toBe(safe);
    expect(matchSafeNotice(safe.earlierTitle, null)).toBe(safe);
    expect(matchSafeNotice(safe.title, 'Rahul deleted the task "Secret"')).toBeNull();
    expect(matchSafeNotice(safe.title, null)).toBeNull();
  });
});

describe('rewording a reminder does not send it again', () => {
  const stages = ['DUE_SOON', 'DUE_TODAY', 'OVERDUE'] as const;

  it.each(stages)('reads %s from the new wording, whatever the task and parent are called', (stage) => {
    for (const title of ['Brief', 'x is overdue. It was due on 1 May 2020.', 'y'.repeat(900)]) {
      const { message } = reminderText(title, '2026-12-02', stage, { subtask: true, parent: 'z'.repeat(900) });
      expect(reminderKey(message)).toBe(reminderKeyFor('2026-12-02', stage));
      expect(message.length).toBeLessThanOrEqual(MAX_MESSAGE_LENGTH);
    }
  });

  it('reads the earlier wording', () => {
    expect(reminderKey('Deadline 2026-12-02: due within 24 hours')).toBe(reminderKeyFor('2026-12-02', 'DUE_SOON'));
    expect(reminderKey('Deadline 2026-12-02: due today')).toBe(reminderKeyFor('2026-12-02', 'DUE_TODAY'));
    expect(reminderKey('Deadline 2026-12-02: overdue')).toBe(reminderKeyFor('2026-12-02', 'OVERDUE'));
    expect(reminderKey(null)).toBeNull();
    expect(reminderKey('Something else')).toBeNull();
  });
});
