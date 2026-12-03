import 'reflect-metadata';
import dotenv from 'dotenv';
dotenv.config();

import { QueryTypes } from 'sequelize';
import sequelize from '../config/database';
import { configuredSchemaMode, findSchemaProblems } from '../config/schema-startup';

// Read-only: would this backend start here with DB_SCHEMA_MODE=validate? Changes nothing and starts no job.
async function main(): Promise<void> {
  try {
    const [who] = await sequelize.query<{ role: string; superuser: boolean; database: string; server: string }>(
      `SELECT current_user::text AS "role", current_setting('is_superuser') = 'on' AS "superuser", current_database()::text AS "database",
              current_setting('server_version') AS "server"`,
      { type: QueryTypes.SELECT },
    );
    console.log(`Database ${who.database}, PostgreSQL ${who.server}, login ${who.role}${who.superuser ? ' (SUPERUSER)' : ''}`);
    console.log(`Configured schema mode: ${configuredSchemaMode()}`);
    const problems = await findSchemaProblems(sequelize);
    for (const problem of problems) console.log(`- ${problem}`);
    console.log(problems.length === 0 ? 'The schema fits this backend.' : `${problems.length} problem(s). The backend would refuse to start.`);
    process.exitCode = problems.length === 0 ? 0 : 1;
  } catch (err) {
    console.error('Schema check failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  } finally {
    await sequelize.close();
  }
}

void main();
