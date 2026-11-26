import sequelize from '../config/database';
import { listSubtaskReviewRepairRows, repairSubtaskReviewStatus, type SubtaskReviewRepairRow } from '../services/subtask-review-repair.service';

// Restores Under Review for subtasks whose design still awaits approval but whose status was reset by a generic edit.
// Dry run unless --apply is passed. Optional filters: --organization=<id> and --subtask=<id>. Safe to run again.
const apply = process.argv.includes('--apply');
const organizationId = process.argv.find((arg) => arg.startsWith('--organization='))?.split('=')[1];
const subtaskId = process.argv.find((arg) => arg.startsWith('--subtask='))?.split('=')[1];

function describe(row: SubtaskReviewRepairRow): string {
  const action = row.outcome.repair ? 'REPAIR' : `SKIP (${row.outcome.reason})`;
  return [
    action,
    `org=${row.organizationId}`,
    `subtask=${row.subtaskId}`,
    `parent=${row.parentTaskId ?? 'none'}`,
    `"${row.title}"`,
    `status=${row.statusName}`,
    `pendingDesigns=${row.pendingDesignCount}`,
    `submittedBy=${row.submittedBy ?? 'unknown'}`,
  ].join(' | ');
}

async function main(): Promise<void> {
  try {
    await sequelize.authenticate();
    const rows = await listSubtaskReviewRepairRows({ organizationId, subtaskId });

    if (rows.length === 0) {
      console.log('No subtasks have a design awaiting approval. Nothing to check.');
      return;
    }
    for (const row of rows) console.log(describe(row));
    const repairable = rows.filter((row) => row.outcome.repair);
    console.log(`\n${rows.length} subtask(s) with a design awaiting approval; ${repairable.length} would be restored to Under Review.`);

    if (!apply) {
      console.log('Dry run only. No data was changed. Re-run with --apply to restore the subtasks listed as REPAIR.');
      return;
    }

    let repaired = 0;
    for (const row of repairable) {
      const result = await repairSubtaskReviewStatus(row.organizationId, row.subtaskId);
      if (result.repaired) {
        repaired += 1;
        console.log(`REPAIRED subtask=${row.subtaskId} org=${row.organizationId}`);
      } else {
        console.log(`NOT CHANGED subtask=${row.subtaskId} org=${row.organizationId} (${result.reason})`);
      }
    }
    console.log(`Repair complete: ${repaired} of ${repairable.length} subtask(s) restored to Under Review.`);
  } catch (err) {
    console.error('Repair failed:', err);
    process.exitCode = 1;
  } finally {
    await sequelize.close();
  }
}

void main();
