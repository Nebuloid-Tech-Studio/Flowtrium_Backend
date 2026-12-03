import 'reflect-metadata';
import dotenv from 'dotenv';
dotenv.config();

import sequelize from '../config/database';
import { inspectSchemaReadiness, SchemaConfigurationError } from '../config/schema-startup';

// Read-only startup preflight: configuration, schema compatibility and canonical-role authorization are separate verdicts.
// Exit 0: validation permits startup; 1: refused or inspection failed; 2: development sync would run, so readiness is unverified.
// Bootstrap, background jobs and real external providers are still checked separately by CI and the cutover smoke tests.
async function main(): Promise<void> {
  try {
    const readiness = await inspectSchemaReadiness(sequelize);
    console.log(`Database ${readiness.database}, PostgreSQL ${readiness.server}, login ${readiness.role}${readiness.superuser ? ' (SUPERUSER)' : ''}`);
    console.log(`Configured schema mode: ${readiness.configuredMode}; effective schema mode: ${readiness.effectiveMode}`);
    console.log(`Schema compatibility: ${readiness.schemaProblems.length === 0 ? 'PASS. The schema fits this backend.' : 'FAIL. Apply the reviewed migrations first.'}`);
    for (const problem of readiness.schemaProblems) console.log(`- ${problem}`);
    console.log(
      `Database-role authorization: ${readiness.roleProblems.length > 0 ? 'FAIL. Use a restricted application login; see docs/DATABASE_ROLE_CUTOVER.md.' :
        readiness.canonical ? 'PASS (canonical boundary).' : 'PASS (pre-migration compatibility phase; canonical boundary is not installed).'}`,
    );
    for (const problem of readiness.roleProblems) console.log(`- ${problem}`);
    if (readiness.roleProblems.length > 0 || (readiness.effectiveMode === 'validate' && readiness.schemaProblems.length > 0)) {
      console.log('Startup readiness: FAIL. The backend would refuse to start. Nothing was changed.');
      process.exitCode = 1;
    } else if (readiness.effectiveMode === 'sync') {
      console.log('Startup readiness: UNVERIFIED. Development synchronization would run; this read-only command did not run it. Set DB_SCHEMA_MODE=validate to verify without DDL.');
      process.exitCode = 2;
    } else {
      console.log('Startup readiness: PASS (schema and database-role checks; bootstrap and external services are separate). Nothing was changed.');
      process.exitCode = 0;
    }
  } catch (err) {
    // Never print a driver error or connection object: either can contain connection details supplied by the driver/server.
    console.error('Startup readiness: FAIL.', err instanceof SchemaConfigurationError ? err.message :
      'Could not inspect the database. Check connectivity, credentials and migration completeness privately; connection details are not logged.');
    process.exitCode = 1;
  } finally {
    await sequelize.close();
  }
}

void main();
