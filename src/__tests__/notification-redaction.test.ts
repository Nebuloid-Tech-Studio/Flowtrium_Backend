// What a person is shown of a notification once they can no longer open what it is about.

import { SAFE_NOTICES } from '../services/notification-messages';
import {
  UNAVAILABLE_TITLE,
  presentNotice,
  type FullNotice,
} from '../services/notification-redaction';

const full: FullNotice = {
  id: 'n-1',
  type: 'MENTION',
  title: 'Asha mentioned you on "Secret launch"',
  message: 'The codename is Falcon',
  taskId: 'task-secret',
  parentTaskId: 'parent-secret',
  projectId: 'project-secret',
  deliverableId: 'design-secret',
  actorName: 'Asha',
  read: false,
  createdAt: new Date('2026-11-27T00:00:00Z'),
};
const closed = { readable: false, linksProject: false };
const open = { readable: true, linksProject: true };

describe('a notification about something no longer open to the reader', () => {
  it('keeps only its identity, read state and time', () => {
    expect(presentNotice(full, closed)).toEqual({
      id: 'n-1',
      type: 'UNAVAILABLE',
      title: UNAVAILABLE_TITLE,
      message: null,
      taskId: null,
      parentTaskId: null,
      projectId: null,
      deliverableId: null,
      actorName: null,
      read: false,
      createdAt: full.createdAt,
      available: false,
    });
    expect(JSON.stringify(presentNotice(full, closed))).not.toMatch(/secret|Falcon|Asha|mentioned/i);
  });

  it('is shown in full while it is open to them', () => {
    expect(presentNotice(full, open)).toEqual({ ...full, available: true });
  });

  it('tells a project participant who cannot open the page, without linking to it', () => {
    const about = { ...full, taskId: null, parentTaskId: null, deliverableId: null };
    expect(presentNotice(about, { readable: true, linksProject: false })).toMatchObject({
      title: full.title,
      projectId: null,
      available: true,
    });
  });
});

describe('a notification with no reference to check', () => {
  const bare = { ...full, taskId: null, parentTaskId: null, projectId: null, deliverableId: null };

  it('keeps a safe deletion or removal wording, and nothing else', () => {
    for (const { title, message, earlierTitle } of Object.values(SAFE_NOTICES)) {
      // As stored now, and as stored before these notices had a message.
      for (const stored of [{ title, message }, { title: earlierTitle, message: null }]) {
        expect(presentNotice({ ...bare, type: 'PROJECT_UPDATED', ...stored }, open)).toMatchObject({
          type: 'PROJECT_UPDATED',
          title,
          message,
          actorName: null,
          available: true,
        });
      }
    }
  });

  it('does not let a safe title carry any other message', () => {
    const forged = { ...bare, title: SAFE_NOTICES.taskDeleted.title, message: 'Asha deleted "Secret launch"' };
    expect(presentNotice(forged, open)).toMatchObject({ title: UNAVAILABLE_TITLE, message: null, available: false });
  });

  it('withholds any other wording, such as an older notice naming what was deleted', () => {
    const old = { ...bare, title: 'The project "Secret launch" was deleted' };
    expect(presentNotice(old, open)).toMatchObject({ title: UNAVAILABLE_TITLE, message: null, available: false });
  });
});
