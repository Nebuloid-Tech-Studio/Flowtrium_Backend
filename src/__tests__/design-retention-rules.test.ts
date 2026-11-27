// Which design versions' files may be removed. Anything still somebody's working or approved file is always kept.

import {
  DEFAULT_RETENTION_DAYS,
  classifyVersion,
  cleanupEnabled,
  libraryVersionId,
  retentionDaysFrom,
  type RetentionTaskFacts,
  type RetentionVersion,
} from '../services/design-retention-rules';

const NOW = new Date('2026-12-01T00:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);

function version(
  versionNumber: number,
  approvalStatus: string | null,
  options: Partial<RetentionVersion> = {},
): RetentionVersion {
  return {
    id: `v${versionNumber}`,
    versionNumber,
    approvalStatus,
    submittedAt: daysAgo(90),
    decidedAt: null,
    createdAt: daysAgo(90),
    ...options,
  };
}

const open: RetentionTaskFacts = { requiresApproval: true, underReview: false, completed: false, completedAt: null };
const done: RetentionTaskFacts = { ...open, completed: true, completedAt: daysAgo(40) };

const judge = (target: RetentionVersion, all: RetentionVersion[], task = open, days = 30) =>
  classifyVersion(target, all, task, NOW, days);

describe('files that are always kept', () => {
  it('keeps drafts and approved versions, even superseded approved ones', () => {
    const draft = version(2, 'DRAFT');
    const old = version(1, 'APPROVED');
    const newer = version(3, 'APPROVED');
    expect(judge(draft, [old, draft])).toEqual({ eligible: false, exclusion: 'DRAFT' });
    expect(judge(old, [old, newer], done)).toEqual({ eligible: false, exclusion: 'APPROVED' });
  });

  it('keeps everything on a task under review', () => {
    const rejected = version(1, 'REJECTED', { decidedAt: daysAgo(80) });
    const pending = version(2, 'PENDING_APPROVAL', { submittedAt: daysAgo(70) });
    expect(judge(rejected, [rejected, pending], { ...open, underReview: true })).toEqual({
      eligible: false,
      exclusion: 'ACTIVE_REVIEW',
    });
  });

  it('keeps the current version on an open task, rejected or not', () => {
    const rejected = version(1, 'REJECTED', { decidedAt: daysAgo(80) });
    expect(judge(rejected, [rejected])).toEqual({ eligible: false, exclusion: 'CURRENT_VERSION' });
  });

  it('does not count a newer draft as superseding: the rejected version is still being corrected', () => {
    const rejected = version(1, 'REJECTED', { decidedAt: daysAgo(80) });
    expect(judge(rejected, [rejected, version(2, 'DRAFT')])).toEqual({
      eligible: false,
      exclusion: 'CURRENT_VERSION',
    });
  });

  it('keeps the library version of a design that needs no approval', () => {
    const only = version(1, null);
    expect(judge(only, [only], { ...done, requiresApproval: false })).toEqual({
      eligible: false,
      exclusion: 'CURRENT_ASSET',
    });
  });
});

describe('files that expire', () => {
  const rejected = version(1, 'REJECTED', { decidedAt: daysAgo(60) });
  const replacement = version(2, 'APPROVED', { submittedAt: daysAgo(45) });

  it('removes a superseded rejected version once the period has passed since it was replaced', () => {
    expect(judge(rejected, [rejected, replacement])).toEqual({
      eligible: true,
      reason: 'REJECTED',
      since: daysAgo(45),
    });
    expect(judge(rejected, [rejected, replacement], open, 60)).toEqual({
      eligible: false,
      exclusion: 'WITHIN_RETENTION',
    });
  });

  it('removes superseded pending and no-approval versions as superseded', () => {
    const pending = version(1, 'PENDING_APPROVAL');
    expect(judge(pending, [pending, replacement])).toMatchObject({ eligible: true, reason: 'SUPERSEDED' });
    const plain = version(1, null);
    expect(
      judge(plain, [plain, version(2, null, { submittedAt: daysAgo(45) })], { ...open, requiresApproval: false }),
    ).toMatchObject({ eligible: true, reason: 'SUPERSEDED' });
  });

  it('removes a rejected last version only on a completed task, dated from the later of decision and completion', () => {
    const last = version(1, 'CHANGES_REQUESTED', { decidedAt: daysAgo(80) });
    expect(judge(last, [last], done)).toEqual({ eligible: true, reason: 'CHANGES_REQUESTED', since: daysAgo(40) });
    expect(judge(version(1, 'REJECTED'), [version(1, 'REJECTED')], done)).toEqual({
      eligible: false,
      exclusion: 'NO_DATE',
    });
  });
});

describe('library version and configuration', () => {
  it('shows the latest approved version while a revision is in progress', () => {
    const all = [version(1, 'APPROVED'), version(2, 'REJECTED'), version(3, 'DRAFT')];
    expect(libraryVersionId(all, true)).toBe('v1');
    expect(libraryVersionId([version(1, 'PENDING_APPROVAL')], true)).toBeNull();
    expect(libraryVersionId([version(1, null), version(2, 'DRAFT')], false)).toBe('v1');
  });

  it('defaults to 30 days and keeps cleanup off unless explicitly enabled', () => {
    expect(DEFAULT_RETENTION_DAYS).toBe(30);
    expect(retentionDaysFrom(undefined)).toBe(30);
    expect(retentionDaysFrom('0')).toBe(30);
    expect(retentionDaysFrom('45')).toBe(45);
    expect(cleanupEnabled({})).toBe(false);
    expect(cleanupEnabled({ DESIGN_RETENTION_CLEANUP_ENABLED: '1' })).toBe(false);
    expect(cleanupEnabled({ DESIGN_RETENTION_CLEANUP_ENABLED: 'true' })).toBe(true);
  });
});
