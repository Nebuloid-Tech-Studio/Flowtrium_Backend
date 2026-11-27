/**
 * Which design versions' files may be removed under the retention policy. Pure, so every rule is testable.
 *
 * A version qualifies only when it is no longer anyone's working file: a later version was submitted after it, or it was
 * rejected (or sent back) on a task that has since been completed. Approved versions, drafts, everything on a task under
 * review, and each design's newest submitted version on an open task are always kept. Only the stored file is ever
 * removed; the version record, feedback, comments, annotations and history stay.
 */
export const DEFAULT_RETENTION_DAYS = 30;

export type RetentionReason = 'REJECTED' | 'CHANGES_REQUESTED' | 'SUPERSEDED';

export type RetentionExclusion =
  | 'DRAFT'
  | 'APPROVED'
  | 'ACTIVE_REVIEW'
  | 'CURRENT_ASSET'
  | 'CURRENT_VERSION'
  | 'WITHIN_RETENTION'
  | 'NO_DATE';

export interface RetentionVersion {
  id: string;
  versionNumber: number;
  approvalStatus: string | null;
  submittedAt: Date | null;
  decidedAt: Date | null;
  createdAt: Date;
}

export interface RetentionTaskFacts {
  requiresApproval: boolean;
  underReview: boolean;
  completed: boolean;
  /** When the completed task was last changed. Used as a cautious completion date. */
  completedAt: Date | null;
}

export type RetentionVerdict =
  | { eligible: true; reason: RetentionReason; since: Date }
  | { eligible: false; exclusion: RetentionExclusion };

const keep = (exclusion: RetentionExclusion): RetentionVerdict => ({ eligible: false, exclusion });
const later = (a: Date, b: Date) => (a.getTime() >= b.getTime() ? a : b);

/** The id of the version the asset library shows for this design, or null. */
export function libraryVersionId(versions: RetentionVersion[], requiresApproval: boolean): string | null {
  const shown = versions
    .filter((v) => v.approvalStatus === 'APPROVED' || (v.approvalStatus === null && !requiresApproval))
    .sort((a, b) => b.versionNumber - a.versionNumber)[0];
  return shown?.id ?? null;
}

export function classifyVersion(
  version: RetentionVersion,
  designVersions: RetentionVersion[],
  task: RetentionTaskFacts,
  now: Date,
  retentionDays: number,
): RetentionVerdict {
  if (version.approvalStatus === 'DRAFT') return keep('DRAFT');
  if (version.approvalStatus === 'APPROVED') return keep('APPROVED');
  if (task.underReview) return keep('ACTIVE_REVIEW');
  if (libraryVersionId(designVersions, task.requiresApproval) === version.id) return keep('CURRENT_ASSET');

  const sentBack = version.approvalStatus === 'REJECTED' || version.approvalStatus === 'CHANGES_REQUESTED';
  // Only a submitted version supersedes: a newer draft means this one is still the work being corrected.
  const newer = designVersions.filter(
    (v) => v.versionNumber > version.versionNumber && v.approvalStatus !== 'DRAFT',
  );

  let obsoleteSince: Date;
  if (newer.length > 0) {
    const supersededAt = new Date(
      Math.min(...newer.map((v) => (v.submittedAt ?? v.createdAt).getTime())),
    );
    obsoleteSince = version.decidedAt ? later(version.decidedAt, supersededAt) : supersededAt;
  } else {
    if (!sentBack || !task.completed) return keep('CURRENT_VERSION');
    if (!version.decidedAt || !task.completedAt) return keep('NO_DATE');
    obsoleteSince = later(version.decidedAt, task.completedAt);
  }

  if (now.getTime() - obsoleteSince.getTime() < retentionDays * 24 * 60 * 60 * 1000) {
    return keep('WITHIN_RETENTION');
  }
  const reason: RetentionReason = sentBack ? (version.approvalStatus as RetentionReason) : 'SUPERSEDED';
  return { eligible: true, reason, since: obsoleteSince };
}

/** The retention period from configuration: a whole number of days, at least 1; otherwise the default. */
export function retentionDaysFrom(value: string | undefined): number {
  const days = Number(value);
  return Number.isInteger(days) && days >= 1 ? days : DEFAULT_RETENTION_DAYS;
}

/** Permanent cleanup stays off unless this is set to exactly "true". */
export function cleanupEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.DESIGN_RETENTION_CLEANUP_ENABLED === 'true';
}
