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
    console.log(`Eligible by the retention rules: ${report.eligible.length} file(s)`);
    console.log(
      `Confirmed reclaimable on this server: ${megabytes(report.confirmed.bytes)} in ${report.confirmed.files} file(s), measured on disk`,
    );
    console.log(`  private storage: ${megabytes(report.confirmed.privateBytes)}`);
    console.log(`  local uploads:   ${megabytes(report.confirmed.localBytes)}`);
    console.log(
      `Google Drive, NOT confirmed: ${report.driveUnverified.files} file(s), about ${megabytes(report.driveUnverified.estimatedBytes)} by recorded size`,
    );
    console.log(
      '  Drive was not contacted. Only files it shows with Flowtrium\'s upload tag would be removed; untagged ones are kept.',
    );
    if (report.missingOnServer > 0) {
      console.log(`Eligible records with no file on this server (nothing to reclaim): ${report.missingOnServer}`);
    }
    console.log('Kept, by reason (design versions):');
    for (const [reason, count] of Object.entries(report.excluded).sort()) console.log(`  ${reason}: ${count}`);

    if (process.argv.includes('--files')) {
      for (const file of report.eligible) {
        console.log(
          [
            `org=${file.organizationId}`,
            `kind=${file.kind}`,
            file.kind === 'DRIVE' ? 'drive=unverified' : 'server',
            `recordedSize=${file.fileSize}`,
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
