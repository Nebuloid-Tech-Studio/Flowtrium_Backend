import sequelize from '../config/database';
import { listRevisionRepairRows, repairRevisionTask, type RevisionRepairRow } from '../services/task-revision-repair.service';

// Repairs tasks left Under Review by a design rejection made before the synchronization fix. Dry run unless --apply is
// passed. Optional filters: --organization=<id> and --task=<id>. Safe to run again: a repaired task no longer matches.
const apply = process.argv.includes('--apply');
const organizationId = process.argv.find((arg) => arg.startsWith('--organization='))?.split('=')[1];
const taskId = process.argv.find((arg) => arg.startsWith('--task='))?.split('=')[1];

function describe(row: RevisionRepairRow): string {
  const action = row.outcome.repair ? 'REPAIR' : `SKIP (${row.outcome.reason})`;
  return [
    action,
    `org=${row.organizationId}`,
    `task=${row.taskId}`,
    `"${row.title}"`,
    `status=${row.statusName}`,
    `storedProgress=${row.storedProgress}`,
    `design=${row.blockingDeliverableId ?? 'none'}`,
    `decision=${row.decision ?? 'none'}`,
    `version=${row.versionNumber ?? 'none'}`,
    `decidedAt=${row.decidedAt ? row.decidedAt.toISOString() : 'unknown'}`,
    `reviewer=${row.reviewerId ?? 'unknown'}`,
  ].join(' | ');
}

async function main(): Promise<void> {
  try {
    await sequelize.authenticate();
    const rows = await listRevisionRepairRows({ organizationId, taskId });
    const repairable = rows.filter((row) => row.outcome.repair);

    if (rows.length === 0) {
      console.log('No tasks are currently Under Review. Nothing to check.');
      return;
    }
    for (const row of rows) console.log(describe(row));
    console.log(`\n${rows.length} task(s) Under Review; ${repairable.length} would be returned for revision.`);

    if (!apply) {
      console.log('Dry run only. No data was changed. Re-run with --apply to repair the tasks listed as REPAIR.');
      return;
    }

    let repaired = 0;
    for (const row of repairable) {
      const result = await repairRevisionTask(row.organizationId, row.taskId);
      if (result.repaired) {
        repaired += 1;
        console.log(`REPAIRED task=${row.taskId} org=${row.organizationId}`);
      } else {
        console.log(`NOT CHANGED task=${row.taskId} org=${row.organizationId} (${result.reason})`);
      }
    }
    console.log(`Repair complete: ${repaired} of ${repairable.length} task(s) returned for revision.`);
  } catch (err) {
    console.error('Repair failed:', err);
    process.exitCode = 1;
  } finally {
    await sequelize.close();
  }
}

void main();
