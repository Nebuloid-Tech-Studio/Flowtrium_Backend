import { ActivityEvent } from '../models/activity-event.model';

export type ActivityEventAction =
  | 'ATTENDANCE_CHECKED_IN'
  | 'ATTENDANCE_CHECKED_OUT'
  | 'ATTENDANCE_AUTO_CLOSED'
  | 'ATTENDANCE_BREAK_STARTED'
  | 'ATTENDANCE_BREAK_ENDED'
  | 'ATTENDANCE_ENTRY_REQUESTED'
  | 'ATTENDANCE_ENTRY_APPROVED'
  | 'ATTENDANCE_ENTRY_REJECTED'
  | 'DEVICE_REGISTERED'
  | 'DEVICE_UPDATED'
  | 'DEVICE_REVOKED'
  | 'SIGNED_IN'
  | 'PROJECT_CREATED'
  | 'PROJECT_UPDATED'
  | 'PROJECT_STATUS_CHANGED'
  | 'PROJECT_ARCHIVED'
  | 'PROJECT_RESTORED'
  | 'PROJECT_DELETED'
  | 'TASK_DELETED'
  | 'PROJECT_MEMBER_ADDED'
  | 'PROJECT_MEMBER_REMOVED'
  | 'MILESTONE_ADDED'
  | 'MILESTONE_COMPLETED'
  | 'MILESTONE_REOPENED'
  | 'MILESTONE_REMOVED'
  | 'PROJECT_FILE_UPLOADED'
  | 'PROJECT_FILE_REMOVED'
  | 'PROJECT_FILE_VERSION_UPLOADED'
  | 'PROJECT_FOLDER_CREATED'
  | 'PROJECT_FOLDER_RENAMED'
  | 'PROJECT_FOLDER_REMOVED'
  | 'CO_MANAGER_ADDED'
  | 'CO_MANAGER_UPDATED'
  | 'CO_MANAGER_REMOVED'
  | 'PROJECT_DELETION_REQUESTED'
  | 'PROJECT_DELETION_APPROVED'
  | 'PROJECT_DELETION_REJECTED';

export interface ActivityEventInput {
  organizationId: string;
  userId: number | null;
  action: ActivityEventAction;
  projectId?: string | null;
  subject?: string | null;
  details?: Record<string, unknown> | null;
}

/** Best-effort: a failed log line must never break the action it describes. */
export async function recordActivity(input: ActivityEventInput): Promise<void> {
  try {
    await ActivityEvent.create({
      organizationId: input.organizationId,
      userId: input.userId,
      action: input.action,
      projectId: input.projectId ?? null,
      subject: input.subject ? input.subject.slice(0, 255) : null,
      details: input.details ?? null,
    });
  } catch (err) {
    console.error('Failed to record activity:', err);
  }
}
