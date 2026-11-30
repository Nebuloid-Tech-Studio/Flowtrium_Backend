/**
 * What a person is shown of a stored notification. If they can no longer open what it is about, nothing of it is sent:
 * no wording, no ids, no actor and no kind. Pure, so the rules are testable.
 */
import { fallbackMessage, matchSafeNotice } from './notification-messages';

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
  // A row without a reference is shown only as one of the fixed safe notices.
  const safe = referenceless ? matchSafeNotice(notice.title, notice.message) : null;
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
  // Sent from the fixed wording, never from what is stored.
  if (safe) return { ...notice, ...noReference, title: safe.title, message: safe.message, available: true };
  // Someone who takes part in a project without being able to open its page is told, but given no link to it.
  return {
    ...notice,
    // Older records may have no message. They get one that says only what their kind says.
    message: notice.message?.trim() ? notice.message : fallbackMessage(notice.type),
    projectId: notice.taskId || access.linksProject ? notice.projectId : null,
    available: true,
  };
}
