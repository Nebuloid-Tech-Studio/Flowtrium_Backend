/**
 * The wording of every notification: a short title saying what kind of thing happened, and a message saying who did what
 * to which item, with the values that changed. Pure, so the wording is testable.
 *
 * Every builder gives a usable message when optional details are missing: it never prints "undefined", "null", an id or
 * an enum value. Who may read a message is decided elsewhere; a builder includes only what it is given.
 */

export const NOTIFICATION_TYPES = [
  'TASK_ASSIGNED',
  'REVIEW_REQUESTED',
  'TASK_APPROVED',
  'TASK_REJECTED',
  'TASK_REOPENED',
  'COMMENT_ADDED',
  'DESIGN_DECISION',
  'ADDED_TO_PROJECT',
  'DEADLINE_REMINDER',
  'MENTION',
  'PROJECT_UPDATED',
  'FILE_SHARED',
  'TASK_UPDATED',
  'DESIGN_COMMENT',
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/**
 * Used when a notification has no message of its own: older records, and as a last resort for new ones. They say only
 * what the kind of notification already tells, so nothing is invented. A new type does not compile without one.
 */
export const FALLBACK_MESSAGES: Record<NotificationType, string> = {
  TASK_ASSIGNED: 'You were given a task. Open it to see the details.',
  REVIEW_REQUESTED: 'Work is waiting for your review.',
  TASK_APPROVED: 'A task you are involved in was approved.',
  TASK_REJECTED: 'Changes were requested on a task you are involved in.',
  TASK_REOPENED: 'A task you are involved in was reopened.',
  COMMENT_ADDED: 'There is a new comment on a task you follow.',
  DESIGN_DECISION: 'A decision was made on a design you are involved with.',
  ADDED_TO_PROJECT: 'Your involvement in a project changed. Open it to see the details.',
  DEADLINE_REMINDER: 'A deadline for your work needs attention.',
  MENTION: 'You were mentioned in a comment.',
  PROJECT_UPDATED: 'A project you are involved in was updated.',
  FILE_SHARED: 'A file was shared with you.',
  TASK_UPDATED: 'A task you are involved in was updated.',
  DESIGN_COMMENT: 'There is a new comment on a design you are involved with.',
};

const GENERIC_FALLBACK = 'Open this notification to see the details.';

export const fallbackMessage = (type: string): string =>
  (FALLBACK_MESSAGES as Record<string, string | undefined>)[type] ?? GENERIC_FALLBACK;

export const MAX_MESSAGE_LENGTH = 600;
export const MAX_EXCERPT_LENGTH = 300;

export interface Notice {
  title: string;
  message: string;
}

type Maybe = string | null | undefined;

/** One line of text, or null when there is nothing usable. */
function tidy(value: Maybe): string | null {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  return text && text !== 'undefined' && text !== 'null' ? text : null;
}

/** Cut by characters, not code units, so an emoji is never split. */
function shorten(text: string, max: number): string {
  const characters = Array.from(text);
  return characters.length <= max ? text : `${characters.slice(0, max - 1).join('').trimEnd()}…`;
}

export const excerpt = (text: Maybe): string | null => {
  const line = tidy(text);
  return line ? shorten(line, MAX_EXCERPT_LENGTH) : null;
};

export const clipMessage = (message: string): string => shorten(message.trim(), MAX_MESSAGE_LENGTH);

export const personName = (name: Maybe): string => tidy(name) ?? 'Someone';

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** "2026-12-02" as "2 December 2026"; null for anything that is not a date. */
export function formatDay(value: Maybe): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? '');
  const month = match ? MONTHS[Number(match[2]) - 1] : undefined;
  return match && month ? `${Number(match[3])} ${month} ${match[1]}` : null;
}

/** The reverse of formatDay. */
export function parseDay(text: string): string | null {
  const match = /^(\d{1,2}) ([A-Z][a-z]+) (\d{4})$/.exec(text);
  const month = match ? MONTHS.indexOf(match[2]) + 1 : 0;
  return match && month > 0 ? `${match[3]}-${String(month).padStart(2, '0')}-${match[1].padStart(2, '0')}` : null;
}

/** "ON_HOLD" as "On hold". */
export function enumLabel(value: Maybe): string | null {
  const words = tidy(value)?.replace(/_/g, ' ').toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : null;
}

const quoted = (name: Maybe, otherwise: string): string => {
  const clean = tidy(name);
  return clean ? `"${shorten(clean, 120)}"` : otherwise;
};
const inProject = (project: Maybe): string => (tidy(project) ? ` in the ${quoted(project, '')} project` : '');
const theProject = (project: Maybe): string => (tidy(project) ? `the ${quoted(project, '')} project` : 'a project');
/** Parent context. Only the kinds listed in PARENT_CONTEXT_TYPES may use it. */
const underParent = (parent: Maybe): string => (tidy(parent) ? ` under ${quoted(parent, '')}` : '');
const said = (label: string, text: Maybe): string => (excerpt(text) ? ` ${label}: "${excerpt(text)}"` : '');
const nounFor = (subtask?: boolean): string => (subtask ? 'subtask' : 'task');
const capitalized = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

const notice = (title: string, message: string): Notice => ({ title, message: clipMessage(message) });

export interface ValueChange {
  field: 'status' | 'deadline' | 'priority';
  /** As shown to people: a status name, a formatted date, a priority label. */
  from: string | null;
  to: string | null;
}

/** "changed the deadline of X from A to B", with what is known. */
function changePhrase(change: ValueChange, of: string): string {
  const from = tidy(change.from);
  const to = tidy(change.to);
  if (change.field === 'deadline' && !to) return `removed the deadline${of}${from ? ` (it was ${from})` : ''}`;
  if (!to) return `changed the ${change.field}${of}`;
  if (!from) return `set the ${change.field}${of} to ${to}`;
  return `changed the ${change.field}${of} from ${from} to ${to}`;
}

/** A further change, as its own sentence. */
function changeSentence(change: ValueChange): string {
  const label = capitalized(change.field);
  const from = tidy(change.from);
  const to = tidy(change.to);
  if (change.field === 'deadline' && !to) return `The deadline was removed${from ? ` (it was ${from})` : ''}.`;
  if (!to) return `${label} changed.`;
  return from ? `The ${change.field} changed from ${from} to ${to}.` : `The ${change.field} was set to ${to}.`;
}

const CHANGE_TITLES = { deadline: 'Deadline Changed', priority: 'Priority Changed', status: 'Status Changed' };

function listed(items: string[]): string {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

export const compose = {
  taskAssigned: (i: { actor: Maybe; task: Maybe; project: Maybe }) =>
    notice('Task Assigned', `${personName(i.actor)} assigned you the task ${quoted(i.task, 'to work on')}${inProject(i.project)}.`),

  subtaskAssigned: (i: { actor: Maybe; subtask: Maybe; parent: Maybe; project: Maybe }) =>
    notice(
      'Subtask Assigned',
      `${personName(i.actor)} assigned you the subtask ${quoted(i.subtask, 'to work on')}${underParent(i.parent)}${inProject(i.project)}.`,
    ),

  assignmentRemoved: (i: { actor: Maybe; task: Maybe; project: Maybe; subtask?: boolean }) =>
    notice(
      'Assignment Removed',
      `${personName(i.actor)} removed your assignment to the ${nounFor(i.subtask)} ${quoted(i.task, 'you were working on')}${inProject(i.project)}.`,
    ),

  reviewRequested: (i: {
    actor: Maybe;
    task: Maybe;
    project: Maybe;
    parent?: Maybe;
    designs?: number;
    resubmitted?: boolean;
    finalStage?: boolean;
  }) => {
    const what = `${quoted(i.task, 'a task')}${underParent(i.parent)}`;
    const count = i.designs && i.designs > 0 ? ` ${i.designs} design${i.designs === 1 ? '' : 's'} submitted.` : '';
    if (i.finalStage) {
      return notice(
        'Final Approval Needed',
        `${personName(i.actor)} approved ${what}${inProject(i.project)}. It is now waiting for your final approval.`,
      );
    }
    return notice(
      i.resubmitted ? 'Resubmitted for Review' : 'Review Requested',
      `${personName(i.actor)} ${i.resubmitted ? 'resubmitted' : 'submitted'} ${what} for your review${inProject(i.project)}.${count}`,
    );
  },

  taskDecision: (i: {
    actor: Maybe;
    task: Maybe;
    project: Maybe;
    decision: 'APPROVED' | 'REJECTED' | 'REOPENED';
    feedback?: Maybe;
  }) => {
    const who = personName(i.actor);
    const what = `${quoted(i.task, 'a task')}${inProject(i.project)}`;
    if (i.decision === 'APPROVED') return notice('Task Approved', `${who} approved ${what}. It is now complete.`);
    if (i.decision === 'REOPENED') {
      return notice('Task Reopened', `${who} reopened ${what} for more work.${said('Reason', i.feedback)}`);
    }
    return notice('Revision Required', `${who} requested changes to ${what}.${said('Feedback', i.feedback)}`);
  },

  comment: (i: { actor: Maybe; task: Maybe; comment: Maybe }) => {
    const text = excerpt(i.comment);
    return notice(
      'New Comment',
      `${personName(i.actor)} commented on ${quoted(i.task, 'a task')}${text ? `: "${text}"` : '.'}`,
    );
  },

  mention: (i: { actor: Maybe; task: Maybe; comment: Maybe }) => {
    const text = excerpt(i.comment);
    return notice(
      'You Were Mentioned',
      `${personName(i.actor)} mentioned you in a comment on ${quoted(i.task, 'a task')}${text ? `: "${text}"` : '.'}`,
    );
  },

  /** Neither the comment nor the design is named: both stay on the design's page. */
  designComment: (i: { actor: Maybe; task: Maybe }) =>
    notice(
      'New Design Comment',
      `${personName(i.actor)} added a comment on a design in ${quoted(i.task, 'a task')}. Open it to read the comment.`,
    ),

  designDecision: (i: {
    actor: Maybe;
    design: Maybe;
    task: Maybe;
    status: string;
    yours: boolean;
    feedback?: Maybe;
  }) => {
    const who = personName(i.actor);
    const design = tidy(i.design)
      ? `${i.yours ? 'your' : 'the'} design ${quoted(i.design, '')}`
      : i.yours ? 'your design' : 'a design';
    const where = ` on ${quoted(i.task, 'a task')}`;
    const feedback = said('Feedback', i.feedback);
    if (i.status === 'APPROVED') return notice('Design Approved', `${who} approved ${design}${where}.${feedback}`);
    if (i.status === 'REJECTED') return notice('Design Rejected', `${who} rejected ${design}${where}.${feedback}`);
    return notice('Changes Requested', `${who} requested changes to ${design}${where}.${feedback}`);
  },

  /** The copy is a private draft until the parent is submitted, so no design or file is named. */
  designCopiedToParent: (i: { actor: Maybe; parent: Maybe }) =>
    notice('Design Copied', `${personName(i.actor)} copied an approved subtask design into ${quoted(i.parent, 'the parent task')}.`),

  designCopiedFromSubtask: (i: { actor: Maybe; subtask: Maybe }) =>
    notice(
      'Design Copied',
      `${personName(i.actor)} copied your approved design from ${quoted(i.subtask, 'your subtask')} into its parent task.`,
    ),

  taskChanged: (i: {
    actor: Maybe;
    task: Maybe;
    project: Maybe;
    subtask?: boolean;
    outcome?: 'completed' | 'reopened';
    changes: ValueChange[];
  }) => {
    const who = personName(i.actor);
    const noun = nounFor(i.subtask);
    const name = quoted(i.task, `a ${noun}`);
    let title: string;
    let first: string;
    let further = i.changes;
    if (i.outcome) {
      title = `${capitalized(noun)} ${i.outcome === 'completed' ? 'Completed' : 'Reopened'}`;
      first = `${who} ${i.outcome === 'completed' ? 'marked' : 'reopened'} ${name}${i.outcome === 'completed' ? ' as complete' : ''}${inProject(i.project)}.`;
    } else if (i.changes.length > 0) {
      title = i.changes.length === 1 ? CHANGE_TITLES[i.changes[0].field] : `${capitalized(noun)} Updated`;
      first = `${who} ${changePhrase(i.changes[0], ` for ${name}`)}.`;
      further = i.changes.slice(1);
    } else {
      title = `${capitalized(noun)} Updated`;
      first = `${who} updated ${name}${inProject(i.project)}.`;
    }
    return notice(title, [first, ...further.map(changeSentence)].join(' '));
  },

  taskDeleted: (i: { actor: Maybe; task: Maybe; project: Maybe; subtask?: boolean }) =>
    notice(
      i.subtask ? 'Subtask Deleted' : 'Task Deleted',
      `${personName(i.actor)} deleted the ${nounFor(i.subtask)} ${quoted(i.task, 'you were involved in')}${tidy(i.project) ? ` from the ${quoted(i.project, '')} project` : ''}.`,
    ),

  addedToProject: (i: { actor: Maybe; project: Maybe }) =>
    notice('Added to Project', `${personName(i.actor)} added you to ${theProject(i.project)}.`),

  projectCreated: (i: { actor: Maybe; project: Maybe }) =>
    notice('Project Assigned', `${personName(i.actor)} created ${theProject(i.project)} and made you its manager.`),

  managerAssigned: (i: { actor: Maybe; project: Maybe }) =>
    notice('Project Manager Changed', `${personName(i.actor)} made you the manager of ${theProject(i.project)}.`),

  managerReplaced: (i: { actor: Maybe; project: Maybe }) =>
    notice('Project Manager Changed', `${personName(i.actor)} replaced you as the manager of ${theProject(i.project)}.`),

  coManagerAdded: (i: { actor: Maybe; project: Maybe }) =>
    notice('Co-manager Added', `${personName(i.actor)} made you a co-manager of ${theProject(i.project)}.`),

  coManagerChanged: (i: { actor: Maybe; project: Maybe; turnedOn: string[]; turnedOff: string[] }) =>
    notice(
      'Co-manager Permissions Changed',
      [
        `${personName(i.actor)} changed your co-manager permissions on ${theProject(i.project)}.`,
        i.turnedOn.length ? `Turned on: ${listed(i.turnedOn)}.` : '',
        i.turnedOff.length ? `Turned off: ${listed(i.turnedOff)}.` : '',
      ].filter(Boolean).join(' '),
    ),

  coManagerRemoved: (i: { actor: Maybe; project: Maybe }) =>
    notice('Co-manager Removed', `${personName(i.actor)} removed you as a co-manager of ${theProject(i.project)}.`),

  removedFromProject: (i: { actor: Maybe; project: Maybe }) =>
    notice('Removed from Project', `${personName(i.actor)} removed you from ${theProject(i.project)}.`),

  deletionRequested: (i: { actor: Maybe; project: Maybe }) =>
    notice('Project Deletion Requested', `${personName(i.actor)} asked for ${theProject(i.project)} to be deleted. It is waiting for your decision.`),

  deletionRejected: (i: { actor: Maybe; project: Maybe }) =>
    notice('Project Deletion Rejected', `${personName(i.actor)} rejected the request to delete ${theProject(i.project)}. The project is kept.`),

  projectChanged: (i: {
    actor: Maybe;
    project: Maybe;
    event?: 'completed' | 'reopened' | 'archived' | 'restored' | null;
    changes: ValueChange[];
    /** Other fields that changed, by their everyday names. Their values are not shown. */
    otherFields: string[];
  }) => {
    const who = personName(i.actor);
    const name = theProject(i.project);
    const others = i.otherFields.length ? `Also changed: ${listed(i.otherFields)}.` : '';
    if (i.event) {
      const did = {
        completed: `marked ${name} as completed`,
        reopened: `reopened ${name}`,
        archived: `archived ${name}`,
        restored: `restored ${name}`,
      }[i.event];
      return notice(
        `Project ${capitalized(i.event)}`,
        [`${who} ${did}.`, ...i.changes.map(changeSentence), others].filter(Boolean).join(' '),
      );
    }
    if (i.changes.length === 0) {
      const what = i.otherFields.length ? ` Changed: ${listed(i.otherFields)}.` : '';
      return notice('Project Updated', `${who} updated ${name}.${what}`);
    }
    const single = i.changes.length === 1 && !i.otherFields.length;
    return notice(
      single ? `Project ${CHANGE_TITLES[i.changes[0].field]}` : 'Project Updated',
      [`${who} ${changePhrase(i.changes[0], ` of ${name}`)}.`, ...i.changes.slice(1).map(changeSentence), others]
        .filter(Boolean)
        .join(' '),
    );
  },

  fileOnTask: (i: { actor: Maybe; file: Maybe; task: Maybe; project: Maybe }) =>
    notice(
      'File Shared',
      `${personName(i.actor)} shared ${tidy(i.file) ? `the file ${quoted(i.file, '')}` : 'a file'} on ${quoted(i.task, 'a task')}${inProject(i.project)}.`,
    ),

  fileOnProject: (i: { actor: Maybe; file: Maybe; project: Maybe }) =>
    notice(
      'File Shared',
      `${personName(i.actor)} shared ${tidy(i.file) ? `the file ${quoted(i.file, '')}` : 'a file'} in ${theProject(i.project)}.`,
    ),
};

/**
 * The only kinds of notification whose stored message may name a subtask's parent task. Being able to open a subtask does
 * not open its parent, so on a subtask these are shown as stored only to a reader who may open the parent now. That is
 * decided from the kind and the task relationship, never from the wording.
 */
export const PARENT_CONTEXT_TYPES = ['TASK_ASSIGNED', 'REVIEW_REQUESTED', 'DEADLINE_REMINDER'] as const;

export type ParentContextType = (typeof PARENT_CONTEXT_TYPES)[number];

export const mayStoreParentName = (type: string): boolean =>
  (PARENT_CONTEXT_TYPES as readonly string[]).includes(type);

/**
 * What such a notification says to a reader who may not open the parent. The stored message is not used. An assignment
 * is worded again from the records it points to; the other kinds do not hold enough to do that without guessing, so they
 * get their kind's fallback.
 */
export function messageWithoutParent(
  type: string,
  facts: { actor: Maybe; subtask: Maybe; project: Maybe },
): string {
  return type === 'TASK_ASSIGNED'
    ? compose.subtaskAssigned({ ...facts, parent: null }).message
    : fallbackMessage(type);
}

/**
 * Notices about something the person has lost: deleted, or taken from them. They carry no reference, so access cannot be
 * checked again later. Their wording is fixed and names nothing and nobody. `earlierTitle` is how the same notice was
 * stored before it had a message.
 */
export const SAFE_NOTICES = {
  projectDeleted: {
    title: 'Project Deleted',
    message: 'A project you were part of was deleted.',
    earlierTitle: 'A project you were part of was deleted',
  },
  taskDeleted: {
    title: 'Task Deleted',
    message: 'A task you were involved in was deleted.',
    earlierTitle: 'A task you were involved in was deleted',
  },
  subtaskDeleted: {
    title: 'Subtask Deleted',
    message: 'A subtask you were involved in was deleted.',
    earlierTitle: 'A subtask you were involved in was deleted',
  },
  assignmentRemoved: {
    title: 'Assignment Removed',
    message: 'You were removed from a task.',
    earlierTitle: 'You were removed from a task',
  },
  projectRemoved: {
    title: 'Removed from Project',
    message: 'You were removed from a project.',
    earlierTitle: 'You were removed from a project',
  },
  coManagerRemoved: {
    title: 'Co-manager Removed',
    message: 'You were removed as co-manager of a project.',
    earlierTitle: 'You were removed as co-manager of a project',
  },
  managerReplaced: {
    title: 'Project Manager Changed',
    message: 'You are no longer the manager of a project.',
    earlierTitle: 'You are no longer the manager of a project',
  },
} as const;

export type SafeNotice = (typeof SAFE_NOTICES)[keyof typeof SAFE_NOTICES];

/** The title and message to store for a safe notice. */
export const safeNotice = (which: keyof typeof SAFE_NOTICES): Notice => ({
  title: SAFE_NOTICES[which].title,
  message: SAFE_NOTICES[which].message,
});

/**
 * The safe notice a stored row without a reference is, or null. A short title alone is not enough: the stored message
 * must be the fixed one too, so no other wording can pass.
 */
export function matchSafeNotice(title: string, message: string | null): SafeNotice | null {
  return (
    Object.values(SAFE_NOTICES).find(
      (safe) => (title === safe.title && message === safe.message) || title === safe.earlierTitle,
    ) ?? null
  );
}
