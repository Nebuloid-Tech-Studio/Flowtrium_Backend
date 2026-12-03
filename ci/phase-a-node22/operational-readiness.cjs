'use strict';
// CI ONLY: synthetic data in the disposable service. Never point this at a VPS.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const cp = require('node:child_process');
const { Client } = require('pg');
const { verifyDatabaseEnvironment } = require('./database-environment.cjs');
const root = process.cwd(), output = process.env.RUNTIME_RESULTS;
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'phase-a-node22-'));
const database = 'phase_a_node22_' + process.pid;
const file = { DB_HOST: '127.0.0.1', DB_PORT: '5432', DB_NAME: database, DB_USER: 'postgres', DB_PASSWORD: 'postgres' };
const environment = {
  PATH: process.env.PATH, HOME: work, ...file,
  JWT_ACCESS_SECRET: 'ci-only-access-secret', JWT_REFRESH_SECRET: 'ci-only-refresh-secret',
  SUPERADMIN_EMAIL: 'phase-a-runtime@example.test', SUPERADMIN_PASSWORD: 'ci-only-superadmin-password',
  UPLOAD_DIR: path.join(work, 'uploads'),
};
let child, created = false;
const admin = new Client({ host: file.DB_HOST, port: 5432, user: 'postgres', password: 'postgres', database: 'postgres', connectionTimeoutMillis: 5000 });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const bad = /permission denied|must be owner|42501|job failed|maintenance failed|Failed to start server/i;
const dump = () => {
  const r = cp.spawnSync('pg_dump', ['--schema-only', '--host=127.0.0.1', '--port=5432', '--username=postgres', '--dbname=' + database], {
    encoding: 'utf8', timeout: 60000, maxBuffer: 32 * 1024 * 1024,
    env: { PATH: process.env.PATH, PGPASSWORD: 'postgres', LC_ALL: 'C' },
  });
  assert.equal(r.status, 0, 'Schema dump must succeed');
  return r.stdout.split('\n').filter(line => !/^\\(?:un)?restrict [A-Za-z0-9]+$/.test(line)).join('\n');
};
async function stop() {
  if (!child) return;
  const current = child; child = null;
  if (current.exitCode !== null || current.signalCode !== null) return;
  current.kill('SIGTERM');
  for (let i = 0; i < 100; i++) {
    if (current.exitCode !== null || current.signalCode !== null) return;
    await pause(100);
  }
  current.kill('SIGKILL');
  throw new Error('Backend failed to stop within the bound');
}
async function start(settings, label) {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  let text = '';
  child = cp.spawn(process.execPath, [path.join(root, 'dist/app.js')], { cwd: work, env: { ...environment, ...settings, PORT: String(port) } });
  child.on('error', error => { text += '\nSpawn error: ' + error.code; });
  child.stdout.on('data', chunk => { text += chunk.toString(); });
  child.stderr.on('data', chunk => { text += chunk.toString(); });
  let status;
  for (let i = 0; i < 90; i++) {
    if (child.exitCode !== null || child.signalCode !== null) break;
    try { status = (await fetch('http://127.0.0.1:' + port + '/api/auth/me', { signal: AbortSignal.timeout(1500) })).status; } catch {}
    if (status === 401 && text.includes('Server running on')) break;
    await pause(1000);
  }
  fs.writeFileSync(path.join(output, label + '.log'), text);
  assert.equal(status, 401, label + ': unauthenticated health must return 401');
  await pause(3500); // Observe initial bootstrap and background jobs, with no real providers configured.
  assert.equal(child.exitCode, null, label + ': backend exited');
  assert.equal(child.signalCode, null, label + ': backend was killed');
  assert.doesNotMatch(text, bad, label + ': operational failures');
  assert.match(text, /Database connected/);
  if (settings.NODE_ENV === 'production') {
    assert.match(text, /Database schema validated \(login postgres\)/);
    const actual = Object.fromEntries(fs.readFileSync('/proc/' + child.pid + '/environ', 'utf8').split('\0').filter(Boolean).map(item => {
      const split = item.indexOf('='); return [item.slice(0, split), item.slice(split + 1)];
    }));
    verifyDatabaseEnvironment(file, [['actual production process', actual]]);
    for (const key of Object.keys(file)) assert.equal(actual[key], file[key], 'Retained database input changed: ' + key);
    assert.equal(actual.NODE_ENV, 'production');
    assert.equal(actual.DB_SCHEMA_MODE, settings.DB_SCHEMA_MODE);
    assert.equal(fs.realpathSync('/proc/' + child.pid + '/exe'), fs.realpathSync(process.execPath));
  }
  assert.equal((await fetch('http://127.0.0.1:' + port + '/api/auth/me', { signal: AbortSignal.timeout(3000) })).status, 401);
  fs.writeFileSync(path.join(output, label + '.log'), text);
}
async function counts() {
  const db = new Client({ host: file.DB_HOST, port: 5432, user: 'postgres', password: 'postgres', database, connectionTimeoutMillis: 5000 });
  await db.connect();
  try {
    return (await db.query("SELECT (SELECT COUNT(*)::int FROM pg_constraint WHERE contype='u' AND connamespace='public'::regnamespace) AS total, COALESCE(SUM(n-1),0)::int AS redundant FROM (SELECT COUNT(*) AS n FROM pg_constraint WHERE contype='u' AND connamespace='public'::regnamespace GROUP BY conrelid,conkey HAVING COUNT(*)>1) x")).rows[0];
  } finally { await db.end(); }
}
(async () => {
  assert.equal(process.version, 'v22.23.2');
  assert.ok(output);
  await admin.connect();
  assert.equal((await admin.query("SELECT split_part(current_setting('server_version'),' ',1) AS version")).rows[0].version, '18.6');
  await admin.query('CREATE DATABASE "' + database + '"'); created = true;
  fs.writeFileSync(path.join(work, '.env'), Object.entries(file).map(([key, value]) => key + '=' + JSON.stringify(value)).join('\n') + '\n', { mode: 0o600 });
  // Build only the synthetic legacy schema; this mode is never used against production.
  await start({ NODE_ENV: 'test', DB_SCHEMA_MODE: 'sync' }, 'synthetic-schema-fixture');
  await stop();
  const before = dump(), uniqueBefore = await counts();
  for (const mode of ['validate', 'unset']) {
    const settings = { NODE_ENV: 'production' };
    if (mode === 'validate') settings.DB_SCHEMA_MODE = 'validate';
    verifyDatabaseEnvironment(file, [['running process', file], ['PM2 cached environment', file], ['PM2 effective configuration', file]]);
    const ready = cp.spawnSync(process.execPath, [path.join(root, 'dist/scripts/check-schema.js')], {
      cwd: work, env: { ...environment, ...settings }, encoding: 'utf8', timeout: 60000, maxBuffer: 16 * 1024 * 1024,
    });
    fs.writeFileSync(path.join(output, 'readiness-' + mode + '.log'), (ready.stdout || '') + (ready.stderr || ''));
    assert.equal(ready.status, 0, 'Readiness must permit production/' + mode);
    assert.match(ready.stdout, /Startup readiness: PASS/);
    assert.match(ready.stdout, /Schema compatibility: PASS/);
    assert.match(ready.stdout, /Database-role authorization: PASS \(pre-migration/);
    assert.match(ready.stdout, /login postgres \(SUPERUSER\)/);
    assert.equal(dump(), before, 'Readiness changed schema');
    await start(settings, 'production-' + mode);
    await stop();
    assert.equal(dump(), before, 'Production startup changed schema');
    assert.deepEqual(await counts(), uniqueBefore, 'Production startup added redundant constraints');
  }
  fs.writeFileSync(path.join(output, 'operational-readiness.json'), JSON.stringify({ success: true, productionStarts: 2, schemaUnchanged: true, uniqueConstraints: uniqueBefore, node: process.version, postgres: '18.6' }) + '\n');
  console.log('Operational readiness: PASS; production/validate and production/unset serve 401 with identical schema and constraint counts.');
})().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(async () => {
  try { await stop(); } catch { process.exitCode = 1; }
  try { if (created) await admin.query('DROP DATABASE "' + database + '" WITH (FORCE)'); } catch { process.exitCode = 1; }
  await admin.end().catch(() => { process.exitCode = 1; });
});
