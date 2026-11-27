import 'reflect-metadata';
import dotenv from 'dotenv';
dotenv.config();

import sequelize from '../config/database';
import { retentionReport } from '../services/design-retention.service';

// A dry run of the design file retention policy. It only reads: the queries run in a read-only transaction, no file is
// touched and Google Drive is not contacted. Options: --organization=<id>, --days=<n>, --files (list each file).
const option = (name: string) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.split('=')[1];
const megabytes = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(2)} MB`;

async function main(): Promise<void> {
  try {
    await sequelize.authenticate();
    const days = Number(option('days'));
    const report = await retentionReport({
      organizationId: option('organization'),
      retentionDays: Number.isInteger(days) && days >= 1 ? days : undefined,
    });

    console.log(`Design file retention, dry run (period: ${report.retentionDays} days)`);
    console.log(`Eligible files: ${report.eligible.length}`);
    console.log(`Estimated reclaimable storage: ${megabytes(report.reclaimableBytes)}`);
    console.log(`  private storage: ${megabytes(report.reclaimableByKind.PRIVATE)}`);
    console.log(`  local uploads:   ${megabytes(report.reclaimableByKind.LOCAL)}`);
    console.log(
      `  Google Drive:    ${megabytes(report.reclaimableByKind.DRIVE)} (only files Drive shows as uploaded and tagged by Flowtrium would be removed; not checked here)`,
    );
    console.log('Kept, by reason (design versions):');
    for (const [reason, count] of Object.entries(report.excluded).sort()) console.log(`  ${reason}: ${count}`);

    if (process.argv.includes('--files')) {
      for (const file of report.eligible) {
        console.log(
          [
            `org=${file.organizationId}`,
            `kind=${file.kind}`,
            `size=${file.fileSize}`,
            `versions=${file.versions.map((v) => `${v.id}:${v.reason}:${v.since.toISOString().slice(0, 10)}`).join(',')}`,
          ].join(' | '),
        );
      }
    }
    console.log('Dry run only. Nothing was changed or deleted.');
  } catch (err) {
    console.error('Report failed:', err);
    process.exitCode = 1;
  } finally {
    await sequelize.close();
  }
}

main();
