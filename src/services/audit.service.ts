import { AdminAuditLog } from '../models/admin-audit-log.model';

export type AuditTargetType = 'ORGANIZATION' | 'USER';

export async function logAdminAction(
  actorEmail: string,
  action: string,
  targetType: AuditTargetType,
  targetId: string | number,
  targetName: string,
): Promise<void> {
  try {
    await AdminAuditLog.create({ actorEmail, action, targetType, targetId: String(targetId), targetName });
  } catch (err) {
    // A logging failure must not undo or misreport an action that already succeeded.
    console.error('Failed to write admin audit log:', err);
  }
}

export async function listAuditLogs() {
  return AdminAuditLog.findAll({ order: [['createdAt', 'DESC']], limit: 500 });
}