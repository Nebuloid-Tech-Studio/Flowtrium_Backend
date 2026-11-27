/**
 * What a person is shown of a stored notification. If they can no longer open what it is about, nothing of it is sent:
 * no wording, no ids, no actor and no kind. Pure, so the rules are testable.
 */

/**
 * Notices about something the person has lost: deleted, or taken from them. They carry no reference, so access cannot be
 * checked again later. Their wording therefore names nothing. Any other notice without a reference is withheld.
 */
export const SAFE_NOTICES = {
  projectDeleted: 'A project you were part of was deleted',
  taskDeleted: 'A task you were involved in was deleted',
  subtaskDeleted: 'A subtask you were involved in was deleted',
  assignmentRemoved: 'You were removed from a task',
  projectRemoved: 'You were removed from a project',
  coManagerRemoved: 'You were removed as co-manager of a project',
  managerReplaced: 'You are no longer the manager of a project',
} as const;

const SAFE_TITLES = new Set<string>(Object.values(SAFE_NOTICES));

export const UNAVAILABLE_TITLE = 'This item is no longer available';
export const UNAVAILABLE_TYPE = 'UNAVAILABLE';

export interface FullNotice {
  id: string;
  type: string;
  title: string;
  message: string | null;
  taskId: string | null;
  parentTaskId: string | null;
  projectId: string | null;
  deliverableId: string | null;
  actorName: string | null;
  read: boolean;
  createdAt: Date;
}

export interface NoticeAccess {
  /** May be told what the notification says. */
  readable: boolean;
  /** May open the project's page. */
  linksProject: boolean;
}

export type PresentedNotice = FullNotice & { available: boolean };

const noReference = {
  message: null,
  taskId: null,
  parentTaskId: null,
  projectId: null,
  deliverableId: null,
  actorName: null,
};

export function presentNotice(notice: FullNotice, access: NoticeAccess): PresentedNotice {
  const referenceless = !notice.taskId && !notice.projectId;
  const safe = referenceless && SAFE_TITLES.has(notice.title);
  if (referenceless ? !safe : !access.readable) {
    // Built field by field, so nothing added to a notification later is passed on by accident.
    return {
      ...noReference,
      id: notice.id,
      type: UNAVAILABLE_TYPE,
      title: UNAVAILABLE_TITLE,
      read: notice.read,
      createdAt: notice.createdAt,
      available: false,
    };
  }
  if (safe) return { ...notice, ...noReference, available: true };
  // Someone who takes part in a project without being able to open its page is told, but given no link to it.
  return { ...notice, projectId: notice.taskId || access.linksProject ? notice.projectId : null, available: true };
}
