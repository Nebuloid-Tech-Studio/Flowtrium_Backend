import { QueryTypes } from 'sequelize';
import type { Sequelize } from 'sequelize-typescript';

/**
 * What the backend does with the database schema when it starts.
 *
 * "sync" is Sequelize's synchronisation, for development and tests. It is NOT limited to creating missing tables: the models'
 * foreign keys are cyclic, so Sequelize runs it with `alter: true`. It retypes columns and drops every column the models do not
 * declare.
 *
 * "validate" only reads. It checks that everything the models use exists and is readable, and otherwise refuses to start. It needs
 * no DDL rights and accepts columns and tables it does not know, so it runs before and after a migration.
 */
export type SchemaMode = 'sync' | 'validate';

/** Safe to show to an operator: contains only the supported configuration choices, never connection details. */
export class SchemaConfigurationError extends Error {}

/** True for the build (dist/*.js), which is what production runs. `npm run dev` and Jest run the TypeScript source. */
const IS_BUILD = __filename.endsWith('.js');

/**
 * Synchronising is for development only, and development has to be evident: NODE_ENV is "development" or "test", or the TypeScript
 * source runs with no NODE_ENV (`npm run dev`). Everything else is production, including a build with no settings at all.
 * In production a missing or empty DB_SCHEMA_MODE validates, and "sync", "force", "alter" or any other value stops the start.
 */
export function configuredSchemaMode(env: NodeJS.ProcessEnv = process.env, isBuild: boolean = IS_BUILD): SchemaMode {
  const value = (env.DB_SCHEMA_MODE ?? '').trim().toLowerCase();
  const declared = (env.NODE_ENV ?? '').trim().toLowerCase();
  const development = declared === 'development' || declared === 'test' || (declared === '' && !isBuild);
  if (value === 'validate') return 'validate';
  if (value === '') return development ? 'sync' : 'validate';
  if (value === 'sync' && development) return 'sync';
  throw new SchemaConfigurationError(
    value === 'sync'
      ? 'DB_SCHEMA_MODE=sync is refused in production: it would alter the database. Use DB_SCHEMA_MODE=validate and apply migrations.'
      : 'DB_SCHEMA_MODE must be "validate", or "sync" in development',
  );
}

interface ColumnRow {
  table: string;
  column: string;
  mandatory: boolean;
  readable: boolean;
  labels: string[] | null;
}

/** Everything that would make a query of this backend fail. Reads the catalogs only. */
export async function findSchemaProblems(sequelize: Sequelize): Promise<string[]> {
  const rows = await sequelize.query<ColumnRow>(
    `SELECT c.relname::text AS "table", a.attname::text AS "column", has_table_privilege(c.oid, 'SELECT') AS "readable",
            a.attnotnull AND NOT a.atthasdef AND a.attidentity = '' AS "mandatory",
            (SELECT array_agg(e.enumlabel::text) FROM pg_enum e WHERE e.enumtypid IN (t.oid, t.typelem)) AS "labels"
       FROM pg_class c
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
       JOIN pg_type t ON t.oid = a.atttypid
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')`,
    { type: QueryTypes.SELECT },
  );
  const tables = new Map<string, Map<string, ColumnRow>>();
  for (const row of rows) {
    if (!tables.has(row.table)) tables.set(row.table, new Map());
    tables.get(row.table)!.set(row.column, row);
  }

  const problems: string[] = [];
  for (const model of Object.values(sequelize.models)) {
    const name = model.getTableName();
    const table = typeof name === 'string' ? name : name.tableName;
    const columns = tables.get(table);
    if (!columns) {
      problems.push(`table ${table} is missing`);
      continue;
    }
    if (![...columns.values()][0].readable) problems.push(`table ${table} may not be read by this login`);
    const known = new Set<string>();
    for (const [attributeName, attribute] of Object.entries(model.getAttributes())) {
      const type = attribute.type as unknown as { key?: string; values?: string[] };
      if (type.key === 'VIRTUAL') continue;
      const column = attribute.field ?? attributeName;
      known.add(column);
      const actual = columns.get(column);
      if (!actual) {
        problems.push(`column ${table}.${column} is missing`);
        continue;
      }
      const absent = type.key === 'ENUM' && actual.labels ? (type.values ?? []).filter((v) => !actual.labels!.includes(v)) : [];
      if (absent.length > 0) problems.push(`column ${table}.${column} does not accept ${absent.join(', ')}`);
    }
    for (const row of columns.values()) {
      if (row.mandatory && !known.has(row.column)) problems.push(`column ${table}.${row.column} is mandatory but unknown to this backend`);
    }
  }
  return problems;
}

interface DatabaseFacts {
  role: string;
  mayCreate: boolean;
  canonical: boolean;
  database: string;
  server: string;
  superuser: boolean;
}

export interface SchemaReadiness extends DatabaseFacts {
  configuredMode: SchemaMode;
  effectiveMode: SchemaMode;
  roleProblems: string[];
  schemaProblems: string[];
}

/** Shared, read-only inspection for actual startup and the operational preflight. Never synchronises or starts a job. */
export async function inspectSchemaReadiness(sequelize: Sequelize): Promise<SchemaReadiness> {
  const configuredMode = configuredSchemaMode();
  const [facts] = await sequelize.query<DatabaseFacts>(
    `SELECT current_user::text AS "role", has_schema_privilege('public', 'CREATE') AS "mayCreate",
            EXISTS (SELECT 1 FROM pg_event_trigger WHERE evtname = 'lineage_guard_schema') AS "canonical",
            current_database()::text AS "database", current_setting('server_version') AS "server",
            current_setting('is_superuser') = 'on' AS "superuser"`,
    { type: QueryTypes.SELECT },
  );

  // The canonical-lineage schema protects its history and approvals by database rights. With an administrator's login those rights
  // mean nothing, so the backend refuses to serve.
  let roleProblems: string[] = [];
  if (facts.canonical) {
    const problems = await sequelize.query<{ problem: string }>(
      'SELECT p AS "problem" FROM public.lineage_application_role_problems(current_user) p',
      { type: QueryTypes.SELECT },
    );
    roleProblems = problems.map((p) => p.problem);
  }

  return {
    ...facts,
    configuredMode,
    effectiveMode: configuredMode === 'sync' && facts.mayCreate && !facts.canonical ? 'sync' : 'validate',
    roleProblems,
    schemaProblems: await findSchemaProblems(sequelize),
  };
}

/** Prepares the schema as configured. Production and the preflight use the same role and schema validation above. */
export async function prepareSchema(sequelize: Sequelize): Promise<SchemaMode> {
  const readiness = await inspectSchemaReadiness(sequelize);
  if (readiness.roleProblems.length > 0) {
    throw new Error(
      `This database requires a restricted application login (DB_USER): ${readiness.roleProblems.join('; ')}. ` +
        'See docs/DATABASE_ROLE_CUTOVER.md.',
    );
  }

  // A login that may not create tables, and a schema under migration control, are never synchronised, whatever is configured.
  if (readiness.effectiveMode === 'sync') {
    await sequelize.sync();
    return 'sync';
  }

  const problems = readiness.schemaProblems;
  if (problems.length > 0) {
    throw new Error(`The database schema does not fit this backend. Nothing was changed. Apply its migrations first:\n- ${problems.join('\n- ')}`);
  }
  console.log(`Database schema validated (login ${readiness.role})`);
  return 'validate';
}
