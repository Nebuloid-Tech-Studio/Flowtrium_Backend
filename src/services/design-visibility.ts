/**
 * Who may see a design version.
 *
 * A version with status DRAFT has never been submitted. It is private to the person who uploaded it: the Owner, the
 * project manager and every other reviewer cannot see it. The one other case is a design integrated from a subtask: its
 * first version keeps the original designer as uploader, so the parent task's assignee (who submits the parent) and the
 * person who integrated it may see it too. The same holds for each later version integrated into that design.
 *
 * Draft access deliberately does not follow "whoever is assigned now": assigning a task to yourself must not reveal
 * another person's unsubmitted work.
 *
 * Every other status (including null, a submitted design that needs no approval) was submitted and is visible to anyone
 * who may open the task. Pure, so the rules are testable.
 */
import { DeliverableApprovalState } from '../types';

export interface VersionFacts {
  id?: string;
  approvalStatus: DeliverableApprovalState | null;
  uploadedBy: number;
  versionNumber: number;
}

export interface DraftAccess {
  viewerId: number;
  taskAssigneeId: number | null;
  /** Who integrated this design from a subtask, or null when it was uploaded directly. */
  integratedBy: number | null;
  /** The versions that came from the subtask, when the design has more than the first. */
  integratedVersionIds?: ReadonlySet<string>;
}

export function isDraft(version: { approvalStatus: DeliverableApprovalState | string | null }): boolean {
  return version.approvalStatus === DeliverableApprovalState.DRAFT;
}

/** A version that came from the subtask: the first one, and every later one recorded as integrated. */
function isIntegratedDraft(
  version: VersionFacts,
  integratedBy: number | null,
  integratedVersionIds?: ReadonlySet<string>,
): boolean {
  if (integratedBy === null) return false;
  return version.versionNumber === 1 || (version.id !== undefined && integratedVersionIds?.has(version.id) === true);
}

export function canSeeVersion(version: VersionFacts, access: DraftAccess): boolean {
  if (!isDraft(version)) return true;
  if (version.uploadedBy === access.viewerId) return true;
  if (!isIntegratedDraft(version, access.integratedBy, access.integratedVersionIds)) return false;
  return access.viewerId === access.integratedBy || access.viewerId === access.taskAssigneeId;
}

/** The task assignee's own unsubmitted work: what a submission by someone else would leave behind. */
export function isAssigneeDraft(
  version: VersionFacts,
  taskAssigneeId: number | null,
  integratedBy: number | null,
  integratedVersionIds?: ReadonlySet<string>,
): boolean {
  if (!isDraft(version) || taskAssigneeId === null) return false;
  return version.uploadedBy === taskAssigneeId || isIntegratedDraft(version, integratedBy, integratedVersionIds);
}

/**
 * A design is visible when at least one of its versions is. A design with no version yet (its upload has not arrived)
 * is shown only to the person who created it and to the task's assignee.
 */
export function canSeeDeliverable(
  deliverable: { createdBy: number },
  versions: VersionFacts[],
  access: DraftAccess,
): boolean {
  if (versions.length === 0) {
    return deliverable.createdBy === access.viewerId || access.taskAssigneeId === access.viewerId;
  }
  return versions.some((version) => canSeeVersion(version, access));
}

/**
 * The newest draft this viewer may see that is newer than the submitted version: their working copy. Older drafts that a
 * later submission has overtaken are not working copies.
 */
export function workingDraft<T extends VersionFacts>(
  versions: T[],
  submittedVersionNumber: number | null,
  access: DraftAccess,
): T | null {
  return (
    versions
      .filter((v) => isDraft(v) && v.versionNumber > (submittedVersionNumber ?? 0) && canSeeVersion(v, access))
      .sort((a, b) => b.versionNumber - a.versionNumber)[0] ?? null
  );
}
