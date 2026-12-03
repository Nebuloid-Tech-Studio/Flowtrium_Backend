# Phase A release candidate and proposed operating procedure

Prepared 2026-12-03. **Review only: production deployment, restart and release-branch promotion are not authorized.**

This document replaces the older Phase A in-place build and automatic rollback instructions in DATABASE_ROLE_CUTOVER.md. It does not authorize phases B, C or D. No migration, database role creation, privilege change, pg_hba edit, credential rotation, reconciliation, frontend change or MagicFrame operation belongs to this procedure.

## Accepted application candidate and evidence

Application basis: `94c0f1c3cf5e2744bd29be865468d1c62333b04e`, tree `87452b4f7b49af6d8c493a8dcb63795448711fe1`, from backend production baseline `0dc2dea2292159cfb49a80218893da1533c890d8`. Frontend baseline remains `4900b0f167d27d4de8bd2855b51a58973151d0a3`.

Run [47065549576](https://github.com/Nebuloid-Tech-Studio/Flowtrium_Backend/actions/runs/47065549576) was read after completion. Both version jobs succeeded, including typecheck and production build:

| Suite | PostgreSQL 16.16 | PostgreSQL 18.6 |
|---|---:|---:|
| Canonical lineage | 186/186 | 186/186 |
| Startup and role | 138/138 | 138/138 |
| Restricted-role modules | 14/14 | 14/14 |
| Restricted-role live screens | 60/60 | 60/60 |
| Design workflow | 248/248 | 248/248 |
| Restricted-role design workflow | 248/248 | 248/248 |
| Total | **894/894** | **894/894** |

Combined: **1,788 passed, zero failures, zero skips**. The compatibility development phase is accepted. This focused run does not establish the pending full release Google 237/237 result.

Local candidate branch: `prepare/phase-a-startup-release`, worktree `D:/Flowtrium/_worktrees/phase-a-startup-release`. The exact final candidate SHA is recorded in the workspace roadmap and handover after the local preparation commits are made. It is not derived from a moving branch at deployment time.

The accepted application is retained intact. The follow-up changes are limited to the two workflow files and this Phase A documentation. Models, model registration, services, routes, controllers, bootstrap, runtime files, dependency manifests/lockfile, migration SQL and tests are identical to the accepted application commit. No new focused run is triggered during preparation. After approved promotion, both normal release CI and startup/role CI must validate the final candidate SHA.

## Exact candidate inventory relative to the production backend baseline

The following **34 paths** form the proposed release diff. Runtime compatibility is only three source files. Keeping the accepted tree avoids cherry-picking away test fixtures or creating a second, unvalidated compatibility implementation.

Runtime compatibility and operational tooling (4):

```text
src/app.ts
src/config/schema-startup.ts
src/scripts/check-schema.ts
package.json
```

`app.ts` replaces only the unconditional sync call with `prepareSchema`; bootstrapData, syncSuperAdmin, Assigned-status initialization and background-job startup remain. The command added to package.json is a manual read-only schema check. The deployed command remains `node dist/app.js`; the lockfile and dependencies do not change. A production build defaults to validate with missing settings and refuses unsafe production modes. A pre-migration administrator is accepted; canonical structure still requires restricted authorization.

Inactive canonical SQL (11):

```text
migrations/canonical-lineage/00-roles.sql
migrations/canonical-lineage/01-structure.sql
migrations/canonical-lineage/02-reconcile.sql
migrations/canonical-lineage/03-rollback-structure.sql
migrations/canonical-lineage/04-operator-grants.sql
migrations/canonical-lineage/05-verify-boundary.sql
migrations/canonical-lineage/06-manifest-fingerprint.sql
migrations/canonical-lineage/parts/a-keys.sql
migrations/canonical-lineage/parts/b-structure.sql
migrations/canonical-lineage/parts/c-partial-keys.sql
migrations/canonical-lineage/parts/d-validate.sql
```

Inactive role-management SQL (8):

```text
migrations/database-role/01-preflight.sql
migrations/database-role/02-create-role.sql
migrations/database-role/03-grants.sql
migrations/database-role/04-verify-role.sql
migrations/database-role/05-drop-role.sql
migrations/database-role/06-other-database.sql
migrations/database-role/manifest.sql
migrations/database-role/role-problems.sql
```

These 19 files accompany the candidate as the exact accepted regression fixtures and reviewed later-phase tooling. Neither production start, build nor package lifecycle invokes them; no migration runner or new npm lifecycle hook is introduced. They execute only through an explicit operator command or the disposable CI fixtures. The deployment script invokes none of them, including the read-only role preflight. Their presence does not activate canonical state or change the production login.

Regression tests (6):

```text
src/__tests__/canonical-lineage.db.test.ts
src/__tests__/design-workflow.db.test.ts
src/__tests__/helpers/canonical-lineage.ts
src/__tests__/restricted-role-modules.db.test.ts
src/__tests__/schema-startup.db.test.ts
src/__tests__/workzen-live.db.test.ts
```

CI definitions (2):

```text
.github/workflows/canonical-lineage-db-validation.yml
.github/workflows/live-screens-ci.yml
```

Documentation (3):

```text
README.md
docs/DATABASE_ROLE_CUTOVER.md
docs/PHASE_A_RELEASE.md
```

Workspace CODE_MAP.md, its generator header and DEVELOPMENT_ROADMAP.md are updated separately outside both repositories. They are not part of this Git tree.

## Differences from the accepted commit and promotion plan

Only four paths differ from `94c0f1c`:

1. The focused workflow also runs on pushes to `hotfix/subtask-assignment-notifications`; its six suites, PostgreSQL 16.16/18.6 matrix, typecheck and build are retained.
2. The normal release workflow makes the current-branch Google matrix job gating and asserts exactly 237 total/passed, zero failed/skipped, and three passing suites. The historical base job stays informational. Unit/contract tests, live-screen tests, PostgreSQL design workflow and the explicit Google summaries/artifacts remain.
3. DATABASE_ROLE_CUTOVER.md directs Phase A to this procedure and removes its unsafe older commands.
4. This document contains the complete proposed preflight, deployment and recovery procedure.

No application executable code differs from the accepted commit. A selective runtime-only cherry-pick is not proposed: it would create composition drift and disconnect the accepted restricted-role/migrated-schema regression fixtures. If application code, dependencies or migration SQL are later changed, the focused dual-version acceptance is required again before promotion.

After explicit release-promotion approval, recheck that the release ref is still `0dc2dea`, fast-forward it to the exact local candidate SHA, and push that ref once without force. Do not merge main or advance the validation branch. That single release push intentionally starts the normal full release workflow and the dual-version startup workflow for the new SHA; no manual dispatch or duplicate rerun is needed. Both runs must be accepted. Production deployment then needs separate explicit approval plus the read-only VPS evidence below. No frontend promotion/build/restart is needed.

The deployment block takes `APPROVED_PHASE_A_SHA` and `APPROVED_RELEASE_CI_RUN` as required inputs. Set them to the reviewed exact SHA and accepted full release run only after separate deployment approval. It checks the remote release tip, target commit, ancestry and the allowed CI/documentation-only differences from the accepted application. It refuses an unexpected runtime/SQL/lockfile change. The candidate is currently local, so the remote-target gate will not pass until promotion is authorized and completed.

## Read-only VPS preflight — one copy-paste block

Run this yourself only when ready to collect evidence; it was not run during preparation. It writes no temporary files and performs no startup, bootstrap, npm build, test, PM2 restart or database modification. It imports only the deployed model metadata and uses READ ONLY transactions. The model files are unchanged in the candidate, so those requirements match its schema inspection. It reports safe PM2/environment fields, table/constraint/index/trigger inventory, and existing redundant unique counts without printing environment contents or row data. Candidate readiness remains an additional gate after its isolated build.

The prepared strategy stops for review if PM2 uses npm/cluster/watch/custom arguments, a different cwd/entry, database connection overrides, a nondefault PM2_HOME, a different database endpoint/cluster, unsafe environment modes or a runtime other than the CI-tested Node 20. Do not change those facts merely to make a gate pass.

```bash
#!/usr/bin/env bash
# READ ONLY. Copy the complete block to the VPS; do not source .env or enable shell tracing.
(
set -Eeuo pipefail
export LC_ALL=C
export GIT_OPTIONAL_LOCKS=0
trap 'printf "Preflight stopped at line %s; nothing was changed.\n" "$LINENO" >&2' ERR
BE=/root/floatrium/Flowtrium_Backend
FE=/root/floatrium/Flowtrium_Frontend
BASE=0dc2dea2292159cfb49a80218893da1533c890d8
FRONT=4900b0f167d27d4de8bd2855b51a58973151d0a3
test "$(id -u)" = 0
for spec in "$BE:$BASE" "$FE:$FRONT"; do
  repo=${spec%:*}; expected=${spec##*:}
  actual=$(git -C "$repo" rev-parse HEAD)
  printf '%s HEAD=%s branch=%s\n' "$repo" "$actual" "$(git -C "$repo" symbolic-ref --quiet --short HEAD || printf detached)"
  test "$actual" = "$expected"
  dirty=$(git -C "$repo" status --porcelain=v1 --untracked-files=no)
  test -z "$dirty" || { printf '%s\n' "$dirty"; exit 1; }
  printf 'Tracked tree clean; untracked paths: %s\n' "$(git -C "$repo" ls-files --others --exclude-standard | wc -l)"
done
printf '\nCapacity and client versions\n'
df -h "$BE" "$FE" /root /var/lib/postgresql
free -m
node --version
sudo -u postgres psql --version
sudo -u postgres pg_dump --version
health() {
  local url=$1 expected=$2 code=000
  for attempt in 1 2 3; do
    code=$(curl --silent --show-error --connect-timeout 3 --max-time 8 --output /dev/null --write-out '%{http_code}' "$url") || code=000
    if [ "$code" = "$expected" ]; then printf '%s -> %s\n' "$url" "$code"; return 0; fi
    sleep 2
  done
  printf 'FAIL %s -> %s (expected %s)\n' "$url" "$code" "$expected" >&2
  return 1
}
health https://api.flowtrium.io/api/auth/me 401
for page in tasks approvals dashboard projects; do health "https://flowtrium.io/$page" 200; done
cd "$BE"
test -f /root/.pm2/pm2.pid && test -S /root/.pm2/rpc.sock
daemon_pid=$(cat /root/.pm2/pm2.pid)
[[ "$daemon_pid" =~ ^[0-9]+$ ]] && kill -0 "$daemon_pid"
node <<'NODE'
const fs = require('fs');
const cp = require('child_process');
const BE = '/root/floatrium/Flowtrium_Backend';
const FE = '/root/floatrium/Flowtrium_Frontend';
const problems = [];
const need = (ok, message) => { if (!ok) problems.push(message); };
const run = cp.spawnSync('pm2', ['jlist'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
if (run.status !== 0) { console.error('Cannot inspect PM2; raw output suppressed.'); process.exit(1); }
let client;
(async () => {
  const list = JSON.parse(run.stdout);
  for (const p of list) console.log(JSON.stringify({ name: p.name, id: p.pm_id, pid: p.pid, status: p.pm2_env.status, restarts: p.pm2_env.restart_time }));
  const matches = list.filter(p => p.name === 'flowtrium-backend');
  if (matches.length !== 1) throw new Error('Expected one backend process');
  const p = matches[0], e = p.pm2_env;
  need(e.status === 'online' && p.pid > 0, 'Backend must be online');
  need(e.pm_cwd === BE && e.pm_exec_path === BE + '/dist/app.js', 'Requires the reviewed direct dist/app.js PM2 entry and original cwd');
  need(e.exec_mode === 'fork_mode' && !e.watch && e.autorestart !== false && !e.cron_restart, 'Requires one fork, no watch/cron restart, autorestart enabled');
  need((e.args || []).length === 0 && (e.node_args || []).length === 0, 'Custom application/interpreter arguments require review');
  const initial = Object.fromEntries(fs.readFileSync(`/proc/${p.pid}/environ`, 'utf8').split('\0').filter(Boolean).map(x => { const i = x.indexOf('='); return [x.slice(0, i), x.slice(i + 1)]; }));
  const dotenv = require(BE + '/node_modules/dotenv');
  const file = dotenv.parse(fs.readFileSync(BE + '/.env'));
  const effective = { ...file, ...initial };
  const safeValue = (v, values) => v == null || v === '' ? '<unset>' : values.includes(v) ? v : '<unrecognized; value suppressed>';
  for (const [source, env] of [['PM2 process environment', initial], ['backend .env', file], ['effective', effective]]) {
    console.log(JSON.stringify({ source, NODE_ENV: safeValue(env.NODE_ENV, ['production','prod','staging','development','test']), DB_SCHEMA_MODE: safeValue(env.DB_SCHEMA_MODE, ['validate','sync','force','alter']), DB_variable_names: Object.keys(env).filter(k => k.startsWith('DB_')).sort() }));
  }
  console.log(JSON.stringify({ backendCwd: e.pm_cwd, backendEntry: e.pm_exec_path, mode: e.exec_mode, node: process.version, PM2Node: e.node_version, NODE_OPTIONS_present: Boolean(initial.NODE_OPTIONS), appArgumentCount: (e.args || []).length, nodeArgumentCount: (e.node_args || []).length }));
  need(!Object.keys(initial).some(k => k.startsWith('DB_') && k !== 'DB_SCHEMA_MODE'), 'PM2 database overrides must be reviewed; .env must be the sole connection source');
  for (const env of [initial, file]) {
    need(!['development','test'].includes((env.NODE_ENV || '').trim().toLowerCase()), 'Production declares a development/test environment');
    need(!env.DB_SCHEMA_MODE || env.DB_SCHEMA_MODE.trim().toLowerCase() === 'validate', 'Unsafe/unrecognized DB_SCHEMA_MODE must be settled before deployment');
  }
  need(!initial.NODE_OPTIONS && !initial.NODE_PATH, 'Custom NODE_OPTIONS/NODE_PATH require review');
  need((process.env.PM2_HOME || '/root/.pm2') === '/root/.pm2' && (initial.PM2_HOME || '/root/.pm2') === '/root/.pm2', 'A nondefault PM2 daemon directory requires review');
  need(process.versions.node.split('.')[0] === '20', 'The prepared build procedure targets the CI-tested Node 20 runtime; review a different VPS runtime first');
  need(fs.realpathSync(`/proc/${p.pid}/exe`) === fs.realpathSync(process.execPath), 'Shell and backend must use the same Node binary');
  const frontend = list.filter(x => x.name === 'flowtrium-frontend');
  need(frontend.length === 1 && frontend[0].pm2_env.status === 'online' && frontend[0].pm2_env.pm_cwd === FE, 'Frontend process/cwd differs from the reviewed baseline');
  need((effective.DB_NAME || 'flowtrium') === 'flowtrium' && (effective.DB_USER || 'postgres') === 'postgres', 'Unexpected effective database or application login');
  need(['localhost','127.0.0.1','::1'].includes(effective.DB_HOST || 'localhost') && Number(effective.DB_PORT || 5432) === 5432, 'Unexpected PostgreSQL endpoint; do not assume the local backup targets it');
  if (problems.length) { for (const x of problems) console.error('BLOCKER: ' + x); process.exitCode = 1; return; }
  // Import only model metadata, never app.js or bootstrap. No Sequelize connection or sync is executed.
  require('reflect-metadata');
  const db = require(BE + '/dist/config/database').default;
  const Client = require(BE + '/node_modules/pg').Client;
  client = new Client({ host: effective.DB_HOST || 'localhost', port: Number(effective.DB_PORT || 5432), database: 'flowtrium', user: 'postgres', password: effective.DB_PASSWORD || 'postgres', connectionTimeoutMillis: 5000 });
  await client.connect();
  await client.query('BEGIN READ ONLY');
  await client.query("SET LOCAL statement_timeout = '30s'");
  const facts = (await client.query(`SELECT current_database() AS database, current_user AS login, current_setting('server_version') AS version,
    pg_get_userbyid(datdba) AS owner, (SELECT system_identifier::text FROM pg_control_system()) AS cluster,
    EXISTS (SELECT 1 FROM pg_event_trigger WHERE evtname='lineage_guard_schema') AS canonical FROM pg_database WHERE datname=current_database()`)).rows[0];
  console.log(JSON.stringify(facts));
  need(facts.version.split(' ')[0] === '18.6' && facts.database === 'flowtrium' && facts.login === 'postgres' && facts.owner === 'postgres' && !facts.canonical, 'Database identity/version/phase differs from Phase A');
  const peer = cp.spawnSync('sudo', ['-u','postgres','psql','-XAt','-v','ON_ERROR_STOP=1','-h','/var/run/postgresql','-p','5432','-d','flowtrium','-c',"SELECT system_identifier::text FROM pg_control_system()"], { encoding: 'utf8' });
  need(peer.status === 0 && peer.stdout.trim() === facts.cluster, 'Application endpoint and local backup cluster differ');
  const rows = (await client.query(`SELECT c.relname AS "table", a.attname AS "column", a.attnotnull AND NOT a.atthasdef AND a.attidentity='' AS mandatory,
    (SELECT array_agg(e.enumlabel::text) FROM pg_enum e WHERE e.enumtypid IN (t.oid,t.typelem)) AS labels
    FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped JOIN pg_type t ON t.oid=a.atttypid
    WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p')`)).rows;
  const tables = new Map();
  for (const r of rows) { if (!tables.has(r.table)) tables.set(r.table,new Map()); tables.get(r.table).set(r.column,r); }
  for (const model of Object.values(db.models)) {
    const n = model.getTableName(), table = typeof n === 'string' ? n : n.tableName, columns = tables.get(table), known = new Set();
    need(Boolean(columns), `Required table missing: ${table}`);
    if (!columns) continue;
    for (const [name, attr] of Object.entries(model.getAttributes())) {
      if (attr.type.key === 'VIRTUAL') continue;
      const column = attr.field || name; known.add(column); const actual = columns.get(column);
      need(Boolean(actual), `Required column missing: ${table}.${column}`);
      if (actual && attr.type.key === 'ENUM' && actual.labels) for (const label of attr.type.values || []) need(actual.labels.includes(label), `Required enum label missing: ${table}.${column}.${label}`);
    }
    for (const r of columns.values()) need(!r.mandatory || known.has(r.column), `Unknown mandatory column: ${table}.${r.column}`);
    console.log(JSON.stringify({ requiredTable: table, requiredColumns: [...known].sort() }));
  }
  for (const [label, sql] of [
    ['tables', `SELECT c.oid,c.relname,pg_get_userbyid(c.relowner) AS owner,c.relkind FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p','v','m','f','S') ORDER BY c.relname`],
    ['constraints', `SELECT c.oid,c.conrelid::regclass::text AS "table",c.conname,c.contype,c.convalidated,c.conkey,c.confrelid::regclass::text AS referenced_table FROM pg_constraint c WHERE c.connamespace='public'::regnamespace ORDER BY 2,3`],
    ['indexes', `SELECT indexrelid::regclass::text AS name,indrelid::regclass::text AS "table",indisunique,indisvalid,indisready,indkey::text FROM pg_index WHERE indrelid IN (SELECT oid FROM pg_class WHERE relnamespace='public'::regnamespace) ORDER BY 1`],
    ['triggers', `SELECT tgrelid::regclass::text AS "table",tgname,tgenabled FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN (SELECT oid FROM pg_class WHERE relnamespace='public'::regnamespace) ORDER BY 1,2`],
    ['redundant_unique_constraints', `SELECT conrelid::regclass::text AS "table",conkey,COUNT(*) AS total,COUNT(*)-1 AS redundant,array_agg(conname ORDER BY conname) AS names FROM pg_constraint WHERE contype='u' AND connamespace='public'::regnamespace GROUP BY conrelid,conkey HAVING COUNT(*)>1 ORDER BY 1,conkey`],
    ['unique_constraint_counts', `SELECT (SELECT COUNT(*) FROM pg_constraint WHERE contype='u' AND connamespace='public'::regnamespace) AS unique_constraints,COUNT(*) AS repeated_keys,COALESCE(SUM(n-1),0) AS redundant_constraints FROM (SELECT COUNT(*) AS n FROM pg_constraint WHERE contype='u' AND connamespace='public'::regnamespace GROUP BY conrelid,conkey HAVING COUNT(*)>1) x`]
  ]) console.log(JSON.stringify({ inventory: label, rows: (await client.query(sql)).rows }));
  await client.query('ROLLBACK');
  await db.close();
  for (const x of problems) console.error('BLOCKER: ' + x);
  console.log(problems.length ? 'Preflight FAIL; no changes made.' : 'Read-only preflight PASS. Candidate readiness and backups are still deployment gates.');
  process.exitCode = problems.length ? 1 : 0;
})().catch(() => { console.error('Preflight inspection failed; connection/configuration details suppressed. No changes were requested.'); process.exitCode = 1; })
  .finally(async () => { if (client) await client.end().catch(() => { process.exitCode = 1; }); });
NODE
)
```

## Complete proposed deployment block — do not execute without separate approval

The strict subshell leaves the current backend's source, dist and node_modules untouched while preparing a detached worktree. It installs the locked dependencies there with `NODE_ENV=production npm ci --include=dev` (the TypeScript compiler is a dev dependency), compiles, and runs the read-only readiness command with the original cwd, original connection settings and explicit production/validate overrides planned for PM2. The isolated release retains the same dependency installation profile used by accepted CI; dependency pruning would require separate packaging validation. No .env is copied into the build worktree.

After every preparation gate succeeds, it stops only the backend, checks out the exact target detached in the existing backend source directory, preserves the original dist directory, links dist to the isolated completed build, and restarts the same PM2 process with only NODE_ENV/DB_SCHEMA_MODE changed. Cwd, .env, uploads and frontend remain in their original locations; the original node_modules are retained for recovery. Default Node main-module realpath resolution loads dependencies from the isolated release, which is why preserve-symlinks flags and custom interpreter arguments are gated out. See [Node's documented symlink behavior](https://nodejs.org/api/cli.html#--preserve-symlinks-main).

The build strategy requires at least 2.5 GiB MemAvailable and a conservative disk budget of twice the database, dist and existing node_modules sizes plus 2 GiB. It does not attempt memory tuning, swap creation or dependency upgrades. If the VPS lacks capacity, prepare/review an off-server artifact strategy rather than rebuilding in place. Release and backup paths must be retained after success because the live dist symlink points into that release.

Backups include the unchanged .env, original build tar, original PM2 configuration, a PostgreSQL custom archive, schema dumps and catalog inventories, with checksums. `pg_restore --list` and a complete decode to /dev/null check the archive without a database connection or restore; this is not a restore rehearsal. This follows [pg_restore's file-output mode](https://www.postgresql.org/docs/18/app-pgrestore.html).

```bash
#!/usr/bin/env bash
# PROPOSED ONLY. No deployment is authorized. Fill the two approval fields only after promotion/full-CI acceptance and deployment approval.
(
set -Eeuo pipefail
set +x
umask 077
export LC_ALL=C
BE=/root/floatrium/Flowtrium_Backend
FE=/root/floatrium/Flowtrium_Frontend
BASE=0dc2dea2292159cfb49a80218893da1533c890d8
FRONT=4900b0f167d27d4de8bd2855b51a58973151d0a3
VALIDATED=94c0f1c3cf5e2744bd29be865468d1c62333b04e
TARGET=${APPROVED_PHASE_A_SHA:?Set the exact candidate SHA approved for deployment}
RELEASE_CI_RUN=${APPROVED_RELEASE_CI_RUN:?Set the accepted full release CI run ID}
DB=flowtrium
KEEP=
BACKEND_ID=
CUTOVER=0
PHASE=approval-gates
die() { printf 'STOP: %s\n' "$1" >&2; return 1; }
on_failure() {
  local code=${2:-$?} line=$1
  trap - ERR INT TERM
  printf 'STOP: phase=%s line=%s exit=%s; evidence=%s\n' "$PHASE" "$line" "$code" "${KEEP:-not-created}" >&2
  if [ "$CUTOVER" = 1 ] && [ -n "$BACKEND_ID" ]; then
    # Quarantine the replacement, including a crash loop. Never switch the link back or start the unsafe old backend.
    pm2 stop "$BACKEND_ID" > "$KEEP/quarantine-stop.log" 2>&1 || printf 'Could not stop replacement; inspect PM2 immediately.\n' >&2
    printf 'Backend recovery now needs explicit authorization. No database restore or old-backend restart was attempted.\n' >&2
  else
    printf 'The running backend and its files have not been switched by this script.\n' >&2
  fi
  exit "$code"
}
trap 'on_failure "$LINENO"' ERR
trap 'on_failure "$LINENO" 130' INT
trap 'on_failure "$LINENO" 143' TERM
[[ "$TARGET" =~ ^[0-9a-f]{40}$ ]] || die 'Pin the separately approved exact release SHA first'
[[ "$RELEASE_CI_RUN" =~ ^[0-9]+$ ]] || die 'Record the accepted full release CI run first'
test "$(id -u)" = 0
for tool in git node npm pm2 sudo psql pg_dump pg_restore tar sha256sum curl flock df free du find sort xargs cmp diff grep awk cut date install mktemp mv ln readlink cp sleep; do command -v "$tool" >/dev/null; done
git_safe() { git -c core.hooksPath=/dev/null "$@"; }
check_checkout() {
  test "$(git_safe -C "$1" rev-parse HEAD)" = "$2"
  test -z "$(git_safe -C "$1" status --porcelain=v1 --untracked-files=no)"
}
check_checkout "$BE" "$BASE"
check_checkout "$FE" "$FRONT"
test -f "$BE/.env"
test -d "$BE/dist" && test ! -L "$BE/dist"
test -z "$(git_safe -C "$BE" ls-files dist node_modules)"
install -d -m 700 /root/flowtrium-phase-a /root/floatrium/.phase-a-releases
exec 9>/root/flowtrium-phase-a/deployment.lock
flock -n 9 || die 'Another Phase A preparation/deployment owns the lock'
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
KEEP=$(mktemp -d "/root/flowtrium-phase-a/${STAMP}.XXXXXX")
RELEASE="/root/floatrium/.phase-a-releases/${STAMP}-${TARGET:0:12}"
test ! -e "$RELEASE"
printf 'Private evidence: %s\nIsolated release: %s\n' "$KEEP" "$RELEASE"
PHASE=target-verification
git_safe -C "$BE" fetch --no-tags origin refs/heads/hotfix/subtask-assignment-notifications > "$KEEP/fetch.log" 2>&1
test "$(git_safe -C "$BE" rev-parse FETCH_HEAD)" = "$TARGET"
test "$(git_safe -C "$BE" rev-parse "$TARGET^{commit}")" = "$TARGET"
git_safe -C "$BE" merge-base --is-ancestor "$BASE" "$TARGET"
git_safe -C "$BE" merge-base --is-ancestor "$VALIDATED" "$TARGET"
# Only the reviewed CI-only preparation may follow the accepted application candidate.
while IFS= read -r path; do
  case "$path" in
    .github/workflows/live-screens-ci.yml|.github/workflows/canonical-lineage-db-validation.yml|docs/DATABASE_ROLE_CUTOVER.md|docs/PHASE_A_RELEASE.md) ;;
    '') ;;
    *) die 'Target differs from validated application outside the reviewed workflow patch' ;;
  esac
done < <(git_safe -C "$BE" diff --name-only "$VALIDATED" "$TARGET")
git_safe -C "$BE" diff --exit-code "$BASE" "$TARGET" -- package-lock.json > "$KEEP/dependency-diff.txt"
git_safe -C "$BE" diff --exit-code "$VALIDATED" "$TARGET" -- src package.json package-lock.json migrations > "$KEEP/runtime-diff.txt"

# Capture secrets only into this root-only directory. They are never sent to the terminal.
test -f /root/.pm2/pm2.pid && test -S /root/.pm2/rpc.sock
daemon_pid=$(cat /root/.pm2/pm2.pid)
[[ "$daemon_pid" =~ ^[0-9]+$ ]] && kill -0 "$daemon_pid"
pm2 jlist > "$KEEP/pm2-before.json"
cp -p -- "$BE/.env" "$KEEP/backend.env"
chmod 600 "$KEEP/backend.env"
if [ -f /root/.pm2/dump.pm2 ]; then cp -p /root/.pm2/dump.pm2 "$KEEP/pm2-dump-before.json"; chmod 600 "$KEEP/pm2-dump-before.json"; fi
sha256sum "$BE/.env" > "$KEEP/live-env.sha256"

cat > "$KEEP/process-tools.cjs" <<'NODE'
const fs = require('fs'), cp = require('child_process'), crypto = require('crypto');
process.on('uncaughtException',()=>{console.error('Private process inspection failed; raw configuration suppressed.');process.exit(1);});
const [action, keep, release] = process.argv.slice(2);
const BE='/root/floatrium/Flowtrium_Backend', FE='/root/floatrium/Flowtrium_Frontend';
const before=JSON.parse(fs.readFileSync(keep+'/pm2-before.json','utf8'));
const one=(list,name)=>{const found=list.filter(p=>p.name===name);if(found.length!==1)throw Error('process count');return found[0];};
const old=one(before,'flowtrium-backend');
const procEnv=pid=>Object.fromEntries(fs.readFileSync(`/proc/${pid}/environ`,'utf8').split('\0').filter(Boolean).map(s=>{const i=s.indexOf('=');return [s.slice(0,i),s.slice(i+1)];}));
const getList=()=>{const r=cp.spawnSync('pm2',['jlist'],{encoding:'utf8',maxBuffer:16*1024*1024});if(r.status!==0)throw Error('PM2 inspection');return JSON.parse(r.stdout);};
const invariant=(ok)=>{if(!ok)throw Error('process/configuration gate');};
const configHash=e=>crypto.createHash('sha256').update(JSON.stringify({env:e.env,mode:e.exec_mode,args:e.args,node_args:e.node_args,watch:e.watch,autorestart:e.autorestart,cron:e.cron_restart})).digest('hex');
const others=list=>list.filter(p=>p.name!=='flowtrium-backend').map(p=>({name:p.name,id:p.pm_id,pid:p.pid,status:p.pm2_env.status,uptime:p.pm2_env.pm_uptime,restarts:p.pm2_env.restart_time,cwd:p.pm2_env.pm_cwd,script:p.pm2_env.pm_exec_path,config:configHash(p.pm2_env)})).sort((a,b)=>a.id-b.id);
const checkOthers=list=>invariant(JSON.stringify(others(list))===JSON.stringify(others(before)));
try {
  if(action==='capture') {
    const e=old.pm2_env, initial=procEnv(old.pid), file=require(BE+'/node_modules/dotenv').parse(fs.readFileSync(BE+'/.env'));
    invariant(e.status==='online'&&old.pid>0&&e.pm_cwd===BE&&e.pm_exec_path===BE+'/dist/app.js');
    invariant(e.exec_mode==='fork_mode'&&!e.watch&&e.autorestart!==false&&!e.cron_restart);
    invariant((e.args||[]).length===0&&(e.node_args||[]).length===0);
    invariant(['node',process.execPath].includes(e.exec_interpreter)&&process.versions.node.split('.')[0]==='20');
    invariant(fs.realpathSync(`/proc/${old.pid}/exe`)===fs.realpathSync(process.execPath));
    invariant(!initial.NODE_OPTIONS&&!initial.NODE_PATH);
    invariant((process.env.PM2_HOME||'/root/.pm2')==='/root/.pm2'&&(initial.PM2_HOME||'/root/.pm2')==='/root/.pm2');
    invariant(!Object.keys(initial).some(k=>k.startsWith('DB_')&&k!=='DB_SCHEMA_MODE'));
    for(const env of [initial,file]) {
      invariant(!['development','test'].includes((env.NODE_ENV||'').trim().toLowerCase()));
      invariant(!env.DB_SCHEMA_MODE||env.DB_SCHEMA_MODE.trim().toLowerCase()==='validate');
    }
    const effective={...file,...initial};
    invariant((effective.DB_NAME||'flowtrium')==='flowtrium'&&(effective.DB_USER||'postgres')==='postgres');
    invariant(['localhost','127.0.0.1','::1'].includes(effective.DB_HOST||'localhost')&&Number(effective.DB_PORT||5432)===5432);
    invariant(Number(effective.PORT||4000)===4000);
    const identity="BEGIN READ ONLY; SELECT (SELECT system_identifier::text FROM pg_control_system())||'|'||split_part(current_setting('server_version'),' ',1)||'|'||current_database()||'|'||current_user||'|'||pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database(); ROLLBACK;";
    const app=cp.spawnSync('psql',['-XqAt','-v','ON_ERROR_STOP=1','-h',effective.DB_HOST||'localhost','-p','5432','-U','postgres','-d','flowtrium','-c',identity],{encoding:'utf8',env:{...initial,PGPASSWORD:effective.DB_PASSWORD||'postgres',PGCONNECT_TIMEOUT:'5'}});
    const peer=cp.spawnSync('sudo',['-u','postgres','psql','-XqAt','-v','ON_ERROR_STOP=1','-h','/var/run/postgresql','-p','5432','-d','flowtrium','-c',identity],{encoding:'utf8'});
    invariant(app.status===0&&peer.status===0&&app.stdout.trim()===peer.stdout.trim()&&app.stdout.trim().endsWith('|18.6|flowtrium|postgres|postgres'));
    const front=one(before,'flowtrium-frontend');invariant(front.pm2_env.status==='online'&&front.pm2_env.pm_cwd===FE);
    fs.writeFileSync(keep+'/planned-environment.json',JSON.stringify({...initial,NODE_ENV:'production',DB_SCHEMA_MODE:'validate'}),{mode:0o600});
    console.log(old.pm_id);
  } else if(action==='before-switch') {
    const current=getList(), p=one(current,'flowtrium-backend');checkOthers(current);
    invariant(p.pm_id===old.pm_id&&p.pid===old.pid&&p.pm2_env.status==='online'&&p.pm2_env.pm_uptime===old.pm2_env.pm_uptime&&p.pm2_env.restart_time===old.pm2_env.restart_time);
  } else if(action==='readiness'||action==='restart') {
    const env=JSON.parse(fs.readFileSync(keep+'/planned-environment.json','utf8'));
    const args=action==='readiness'?[release+'/dist/scripts/check-schema.js']:['restart',String(old.pm_id),'--update-env'];
    const r=cp.spawnSync(action==='readiness'?process.execPath:'pm2',args,{cwd:BE,env,encoding:'utf8',maxBuffer:16*1024*1024});
    fs.writeFileSync(keep+'/'+action+'.log',(r.stdout||'')+(r.stderr||''),{mode:0o600});
    invariant(r.status===0);
    if(action==='readiness') invariant(r.stdout.includes('Startup readiness: PASS')&&r.stdout.includes('Schema compatibility: PASS')&&r.stdout.includes('Database-role authorization: PASS (pre-migration')&&r.stdout.includes('login postgres (SUPERUSER)'));
  } else if(action==='after-switch'||action==='settled') {
    const list=getList(), p=one(list,'flowtrium-backend'), e=p.pm2_env;checkOthers(list);
    invariant(p.pm_id===old.pm_id&&p.pid>0&&p.pid!==old.pid&&e.status==='online'&&e.pm_cwd===BE&&e.pm_exec_path===BE+'/dist/app.js');
    invariant(fs.realpathSync(BE+'/dist')===release+'/dist'&&fs.realpathSync(`/proc/${p.pid}/cwd`)===BE);
    const actual=procEnv(p.pid);invariant(actual.NODE_ENV==='production'&&actual.DB_SCHEMA_MODE==='validate');
    invariant(e.NODE_ENV==='production'&&e.DB_SCHEMA_MODE==='validate');
    if(action==='after-switch') fs.writeFileSync(keep+'/replacement.json',JSON.stringify({pid:p.pid,restarts:e.restart_time,uptime:e.pm_uptime}),{mode:0o600});
    else {const accepted=JSON.parse(fs.readFileSync(keep+'/replacement.json'));invariant(p.pid===accepted.pid&&e.restart_time===accepted.restarts&&e.pm_uptime===accepted.uptime);}
    fs.writeFileSync(keep+'/pm2-'+action+'.json',JSON.stringify(list),{mode:0o600});
  } else throw Error('unknown action');
} catch {console.error('Process/readiness gate failed; inspect private evidence. Raw configuration and driver output are suppressed.');process.exitCode=1;}
NODE
BACKEND_ID=$(node "$KEEP/process-tools.cjs" capture "$KEEP" "$RELEASE")
[[ "$BACKEND_ID" =~ ^[0-9]+$ ]]

cat > "$KEEP/catalog.sql" <<'SQL'
BEGIN READ ONLY;
SET LOCAL statement_timeout='60s';
SET LOCAL timezone='UTC';
SET LOCAL datestyle='ISO, YMD';
SET LOCAL search_path=pg_catalog,public;
WITH inventory AS (
 SELECT 'database' AS kind,datname::text AS name,jsonb_build_object('oid',oid,'owner',pg_get_userbyid(datdba),'acl',datacl,'encoding',encoding,'collate',datcollate,'ctype',datctype) AS value FROM pg_database WHERE datname=current_database()
 UNION ALL SELECT 'schema',nspname,jsonb_build_object('oid',oid,'owner',pg_get_userbyid(nspowner),'acl',nspacl) FROM pg_namespace WHERE nspname!~'^pg_' AND nspname<>'information_schema'
 UNION ALL SELECT 'relation',n.nspname||'.'||c.relname,jsonb_build_object('oid',c.oid,'kind',c.relkind::text,'owner',pg_get_userbyid(c.relowner),'acl',c.relacl,'persistence',c.relpersistence::text,'rls',c.relrowsecurity,'force_rls',c.relforcerowsecurity,'replica_identity',c.relreplident::text,'options',c.reloptions)
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema'
 UNION ALL SELECT 'column',n.nspname||'.'||c.relname||'.'||a.attname,jsonb_build_object('position',a.attnum,'type',format_type(a.atttypid,a.atttypmod),'not_null',a.attnotnull,'default',pg_get_expr(d.adbin,d.adrelid),'identity',a.attidentity::text,'generated',a.attgenerated::text,'collation',a.attcollation,'acl',a.attacl)
 FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum WHERE a.attnum>0 AND NOT a.attisdropped AND n.nspname!~'^pg_' AND n.nspname<>'information_schema'
 UNION ALL SELECT 'constraint',n.nspname||'.'||COALESCE(c.conrelid::regclass::text,'')||'.'||c.conname,jsonb_build_object('oid',c.oid,'definition',pg_get_constraintdef(c.oid,true),'validated',c.convalidated,'deferrable',c.condeferrable,'deferred',c.condeferred) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema'
 UNION ALL SELECT 'index',i.indexrelid::regclass::text,jsonb_build_object('oid',i.indexrelid,'definition',pg_get_indexdef(i.indexrelid),'valid',i.indisvalid,'ready',i.indisready,'clustered',i.indisclustered,'replica_identity',i.indisreplident) FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema'
 UNION ALL SELECT 'trigger',t.tgrelid::regclass::text||'.'||t.tgname,jsonb_build_object('oid',t.oid,'definition',pg_get_triggerdef(t.oid,true),'enabled',t.tgenabled::text,'internal',t.tgisinternal) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema'
 UNION ALL SELECT 'event_trigger',evtname,jsonb_build_object('oid',oid,'event',evtevent,'enabled',evtenabled::text,'owner',pg_get_userbyid(evtowner),'function',evtfoid::regprocedure::text,'tags',evttags) FROM pg_event_trigger
 UNION ALL SELECT 'function',p.oid::regprocedure::text,jsonb_build_object('oid',p.oid,'owner',pg_get_userbyid(p.proowner),'acl',p.proacl,'definition',pg_get_functiondef(p.oid)) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema' AND p.prokind IN ('f','p','w')
 UNION ALL SELECT 'default_acl',d.oid::text,jsonb_build_object('owner',pg_get_userbyid(d.defaclrole),'schema',d.defaclnamespace,'kind',d.defaclobjtype::text,'acl',d.defaclacl) FROM pg_default_acl d
 UNION ALL SELECT 'role',rolname,jsonb_build_object('super',rolsuper,'inherit',rolinherit,'create_role',rolcreaterole,'create_db',rolcreatedb,'login',rolcanlogin,'replicate',rolreplication,'bypass_rls',rolbypassrls,'limit',rolconnlimit,'valid_until',rolvaliduntil) FROM pg_roles
 UNION ALL SELECT 'membership',roleid::text||'.'||member::text,jsonb_build_object('grantor',grantor,'admin',admin_option,'inherit',inherit_option,'set',set_option) FROM pg_auth_members
 UNION ALL SELECT 'redundant_unique',conrelid::regclass::text||'.'||conkey::text,jsonb_build_object('total',COUNT(*),'redundant',COUNT(*)-1,'names',array_agg(conname ORDER BY conname)) FROM pg_constraint WHERE contype='u' AND connamespace='public'::regnamespace GROUP BY conrelid,conkey HAVING COUNT(*)>1
)
SELECT jsonb_build_object('kind',kind,'name',name,'value',value)::text FROM inventory ORDER BY kind COLLATE "C",name COLLATE "C",value::text COLLATE "C";
ROLLBACK;
SQL
snapshot() {
  local label=$1
  sudo -u postgres pg_dump --schema-only -h /var/run/postgresql -p 5432 -d "$DB" > "$KEEP/schema-$label.raw.sql"
  sudo -u postgres psql -XqAt -h /var/run/postgresql -p 5432 -v ON_ERROR_STOP=1 -d "$DB" < "$KEEP/catalog.sql" > "$KEEP/inventory-$label.jsonl"
  node - "$KEEP/schema-$label.raw.sql" "$KEEP/schema-$label.sql" <<'NODE'
const fs=require('fs'),[input,output]=process.argv.slice(2);
// Keep ownership, ACLs, defaults, comments, object order and all SQL. Only random psql safety tokens and tool-version comments differ non-semantically.
const lines=fs.readFileSync(input,'utf8').split('\n').filter(x=>!/^\\(?:un)?restrict [A-Za-z0-9]+$/.test(x)&&!/^-- Dumped (?:from database|by pg_dump) version /.test(x));
fs.writeFileSync(output,lines.join('\n'),{mode:0o600});
NODE
}
compare_schema() {
  local first=$1 second=$2
  if ! cmp -s "$KEEP/schema-$first.sql" "$KEEP/schema-$second.sql" || ! cmp -s "$KEEP/inventory-$first.jsonl" "$KEEP/inventory-$second.jsonl"; then
    diff -u "$KEEP/schema-$first.sql" "$KEEP/schema-$second.sql" > "$KEEP/schema-$first-$second.diff" || :
    diff -u "$KEEP/inventory-$first.jsonl" "$KEEP/inventory-$second.jsonl" > "$KEEP/inventory-$first-$second.diff" || :
    die 'Unexpected schema/ownership/privilege change; private differences retained, no automatic reversal'
  fi
  printf 'Schema and complete catalog inventory identical: %s / %s\n' "$first" "$second"
}
health() {
  local url=$1 expected=$2 code=000
  for attempt in {1..12}; do
    code=$(curl --silent --show-error --connect-timeout 3 --max-time 8 --output /dev/null --write-out '%{http_code}' "$url") || code=000
    if [ "$code" = "$expected" ]; then printf '%s -> %s\n' "$url" "$code"; return 0; fi
    sleep 3
  done
  die "Health did not reach expected status $expected for $url"
}

PHASE=database-and-capacity-gates
test "$(sudo -u postgres psql -XAt -h /var/run/postgresql -p 5432 -v ON_ERROR_STOP=1 -d "$DB" -c "SELECT split_part(current_setting('server_version'),' ',1)||'|'||current_database()||'|'||pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()")" = '18.6|flowtrium|postgres'
test "$(sudo -u postgres psql -XAt -h /var/run/postgresql -p 5432 -v ON_ERROR_STOP=1 -d "$DB" -c "SELECT COUNT(*) FROM pg_event_trigger WHERE evtname='lineage_guard_schema'")" = 0
sudo -u postgres pg_dump --version > "$KEEP/pg-dump-version.txt"
grep -Eq 'PostgreSQL\) 18\.' "$KEEP/pg-dump-version.txt"
DB_BYTES=$(sudo -u postgres psql -XAt -h /var/run/postgresql -p 5432 -v ON_ERROR_STOP=1 -d "$DB" -c "SELECT pg_database_size(current_database())")
DIST_BYTES=$(du -sb "$BE/dist" | cut -f1)
MODULE_BYTES=$(du -sb "$BE/node_modules" | cut -f1)
NEEDED=$((DB_BYTES*2 + DIST_BYTES*2 + MODULE_BYTES*2 + 2147483648))
for directory in "$KEEP" /root/floatrium/.phase-a-releases; do
  available=$(df -PB1 "$directory" | awk 'NR==2 {print $4}')
  test "$available" -ge "$NEEDED" || die 'Insufficient conservative free-space budget for backup and isolated build'
done
test "$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)" -ge 2621440 || die 'Less than 2.5 GiB available; review an off-server artifact build instead'
df -h "$BE" "$KEEP" > "$KEEP/disk-before.txt"
free -m > "$KEEP/memory-before.txt"
health http://127.0.0.1:4000/api/auth/me 401
health https://api.flowtrium.io/api/auth/me 401
for page in tasks approvals dashboard projects; do health "https://flowtrium.io/$page" 200; done

PHASE=backups
tar -C "$BE" -cpf "$KEEP/dist-before.tar" dist
tar -tf "$KEEP/dist-before.tar" > "$KEEP/dist-before.contents"
test -s "$KEEP/dist-before.contents"
sudo -u postgres pg_dump --format=custom -h /var/run/postgresql -p 5432 -d "$DB" > "$KEEP/database-before.dump"
test -s "$KEEP/database-before.dump"
sudo -u postgres pg_restore --list < "$KEEP/database-before.dump" > "$KEEP/database-before.toc"
test -s "$KEEP/database-before.toc"
# Decode every archive section to /dev/null WITHOUT --dbname: no restore connection and no SQL execution.
sudo -u postgres pg_restore --file=/dev/null < "$KEEP/database-before.dump" 2> "$KEEP/archive-integrity.log"
snapshot before
(cd "$KEEP"; sha256sum backend.env dist-before.tar database-before.dump pm2-before.json schema-before.raw.sql schema-before.sql inventory-before.jsonl > BACKUP_SHA256SUMS; sha256sum --check BACKUP_SHA256SUMS > backup-checksums.log)

PHASE=isolated-build
git_safe -C "$BE" worktree add --detach "$RELEASE" "$TARGET" > "$KEEP/worktree-add.log" 2>&1
check_checkout "$RELEASE" "$TARGET"
if git_safe -C "$RELEASE" symbolic-ref --quiet HEAD >/dev/null; then die 'Build checkout is not detached'; fi
(
  cd "$RELEASE"
  NODE_ENV=production npm ci --include=dev --no-audit --no-fund > "$KEEP/npm-ci.log" 2>&1
  NODE_ENV=production NODE_OPTIONS=--max-old-space-size=2048 npm run build > "$KEEP/build.log" 2>&1
)
check_checkout "$RELEASE" "$TARGET"
test -f "$RELEASE/dist/app.js" && test -f "$RELEASE/dist/scripts/check-schema.js"
(cd "$RELEASE"; sha256sum package.json package-lock.json dist/app.js dist/config/schema-startup.js dist/scripts/check-schema.js > "$KEEP/release-build.sha256")
# Keep cwd, .env, upload locations and the PM2 entry path stable. Node follows dist's real path for dependency resolution.
node "$KEEP/process-tools.cjs" before-switch "$KEEP" "$RELEASE"
node "$KEEP/process-tools.cjs" readiness "$KEEP" "$RELEASE"
printf 'Candidate schema/readiness PASS; no application or job was started.\n'
sha256sum --check "$KEEP/live-env.sha256" > "$KEEP/env-unchanged-before.log"
snapshot ready
compare_schema before ready
check_checkout "$BE" "$BASE"
check_checkout "$FE" "$FRONT"
node "$KEEP/process-tools.cjs" before-switch "$KEEP" "$RELEASE"

PHASE=controlled-cutover
CUTOVER=1
pm2 stop "$BACKEND_ID" > "$KEEP/stop.log" 2>&1
git_safe -C "$BE" switch --detach "$TARGET" > "$KEEP/checkout.log" 2>&1
check_checkout "$BE" "$TARGET"
if git_safe -C "$BE" symbolic-ref --quiet HEAD >/dev/null; then die 'Deployment checkout is not detached'; fi
mv -- "$BE/dist" "$KEEP/live-dist-before"
ln -s -- "$RELEASE/dist" "$BE/dist"
test "$(readlink -f "$BE/dist")" = "$RELEASE/dist"
node "$KEEP/process-tools.cjs" restart "$KEEP" "$RELEASE"
health http://127.0.0.1:4000/api/auth/me 401
health https://api.flowtrium.io/api/auth/me 401
for page in tasks approvals dashboard projects; do health "https://flowtrium.io/$page" 200; done
node "$KEEP/process-tools.cjs" after-switch "$KEEP" "$RELEASE"
snapshot after
compare_schema before after
sleep 10
node "$KEEP/process-tools.cjs" settled "$KEEP" "$RELEASE"
snapshot settled
compare_schema before settled
sha256sum --check "$KEEP/live-env.sha256" > "$KEEP/env-unchanged-after.log"
(cd "$RELEASE"; sha256sum --check "$KEEP/release-build.sha256" > "$KEEP/release-build-verified.log")
check_checkout "$BE" "$TARGET"
check_checkout "$FE" "$FRONT"
PHASE=persist-and-receipt
# Saves the same unchanged other-process descriptors too; it does not restart any other process.
pm2 save > "$KEEP/pm2-save.log" 2>&1
node "$KEEP/process-tools.cjs" settled "$KEEP" "$RELEASE"
printf 'target=%s\nvalidated_runtime=%s\naccepted_full_ci=%s\nrelease=%s\nbackup=%s\nbackend_id=%s\n' "$TARGET" "$VALIDATED" "$RELEASE_CI_RUN" "$RELEASE" "$KEEP" "$BACKEND_ID" > "$KEEP/receipt.txt"
(cd "$KEEP"; sha256sum --check BACKUP_SHA256SUMS > backup-checksums-final.log)
PHASE=complete
CUTOVER=0
printf 'Phase A accepted locally: target %s; backend online; schemas identical. Evidence: %s\n' "$TARGET" "$KEEP"
printf 'No frontend restart, migration, role change, reconciliation, database restore or old-backend restart was performed.\n'
)
```

## Schema preservation acceptance

Compare full schema dumps retaining owners, privileges, defaults, comments and SQL order, plus a separately sorted catalog inventory. Keep raw dumps too. Normalize only random psql restrict/unrestrict tokens and pg_dump version-header comments; do not sort or broadly filter SQL. The catalog retains function definitions independently, so normalization does not conceal a changed function body.

The inventory records table/relation identity and ownership, columns/types/defaults/nullability/identity/generated/collation/ACL, constraint identity/definition/validation, index identity/definition/state, internal and user triggers, event triggers, function owner/definition/ACL, schemas, database owner/ACL, default ACLs, role attributes, memberships, and repeated unique keys/counts. It excludes statistics and ordinary row data that naturally change while the application runs. Constraint/index OIDs detect silent replacement even when definitions look identical.

Comparisons run before build versus immediately before switch, and again after startup and settling. Any added/removed/modified schema object, unexpected ACL/owner change, or additional redundant unique stops the operation. Differences remain private. No existing redundant constraint is cleaned up. Unrelated schema/role administration must be coordinated out of this window; a concurrent change is a review stop, not something to filter away.

PM2 verification requires the same backend id, a new stable PID, online status, production/validate in the actual replacement environment, original cwd/entry, the verified dist link, unchanged frontend commit, and unchanged other-process PID/restart/uptime/configuration descriptors. `pm2 save` persists the accepted state only after acceptance; it does not restart other apps. PM2 supports targeting one application independently, as described in [its application configuration documentation](https://pm2.keymetrics.io/docs/usage/application-declaration/).

## Recovery procedure

The failure handler logs only phase/line/status and the private evidence directory. It never prints BASH_COMMAND, a PM2 environment dump, a driver connection object or raw private logs. There is no automatic rollback or database restore.

| Failure | State and exact next action |
|---|---|
| Dependency installation or production build | Original backend PID, cwd, dist, node_modules, .env and checkout are untouched. Leave it running. Inspect npm-ci.log or build.log in the private evidence directory. Keep the failed detached worktree. Correct/review forward and obtain authorization before another deployment attempt; no old-backend restart is needed. |
| Candidate schema readiness | Original backend is still running unchanged. Inspect readiness.log privately. Do not allow startup to create missing objects. A required migration or production configuration correction is a separate reviewed action; Phase A performs neither automatically. |
| Backend startup or backend/frontend health | The replacement is stopped/quarantined, including any PM2 crash loop. Identify the failed phase and inspect restart.log/readiness.log and backend logs privately. Original dist remains at the recorded backup path, its tar is checksummed, original node_modules and .env remain untouched, and both source SHAs remain available. Obtain explicit forward-recovery approval. Do not start the old backend just to restore traffic. |
| Unexpected schema difference before switch | Deployment stops and leaves the original process untouched. Retain raw/normalized dumps, inventories and differences. Identify the external DDL or old-process restart from evidence. No cleanup or schema reversal is automatic. |
| Unexpected schema difference after switch | Replacement is stopped; retain all evidence. Request a reviewed forward correction. Do not restore the pre-release database: ordinary writes may have occurred after its backup. A database restore is a separate destructive recovery decision requiring authorization. |

For any post-stop failure, first record the evidence directory, release directory, original source SHA, dist-link target, PM2 id/status and backup checksums from the receipt/state logs. A failed attempt cannot be blindly rerun: the baseline/regular-dist gates deliberately refuse a partially switched state. A reviewed forward recovery must reverify the intended candidate, environment and schema before starting anything. The original process should never be mistaken for a schema-safe rollback build.

If an explicit authorization later chooses the old backend, review a new downtime plan that preserves/quarantines the candidate link and build, selects the recorded baseline, restores only the recorded original artifacts/configuration, and captures schema inventories before and after that restart. **The old backend calls unsafe Sequelize synchronization and may create redundant constraints or alter schema on restart.** This procedure supplies no destructive restore command and performs no automatic old-backend restart.

## Remaining release and production gates

- Explicit approval to promote the exact local candidate, followed by accepted full release CI (including Google 237/237 and both startup version jobs).
- The actual VPS preflight output: deployed commits, clean tracked trees, Node/PM2 topology, safe variable sources, database identity/cluster and schema fit, resource capacity, process stability and health. Production facts were not re-read during preparation.
- Separate approval of this exact deployment/artifact-switch procedure and its accepted run/SHA inputs; the shell blocks have received static review only and were not executed locally or against production.
- A quiet, coordinated schema/configuration window and a named operator able to inspect private evidence and request recovery approval. Automated recovery must not restart the synchronizing baseline.
- Candidate schema/readiness success before cutover and zero schema differences after it. Real external-provider smoke checks remain the existing operational acceptance responsibility.

Phase B restricted-role cutover and all canonical structural/business/reconciliation work remain separately unauthorized. No Reports or Employee Performance Engine work is included.
