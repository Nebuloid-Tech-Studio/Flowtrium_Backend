'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { verifyDatabaseEnvironment } = require('./database-environment.cjs');

const file = { DB_HOST: '127.0.0.1', DB_PORT: '5432', DB_NAME: 'flowtrium', DB_USER: 'postgres', DB_PASSWORD: 'synthetic-private-value' };
const sources = () => [['running process', { ...file }], ['PM2 cached environment', { ...file }], ['PM2 effective configuration', { ...file }]];
let cases = 0;
verifyDatabaseEnvironment(file, sources()); cases++;
verifyDatabaseEnvironment(file, [['running process', {}]]); cases++;
for (const key of Object.keys(file)) {
  for (let i = 0; i < 3; i++) {
    const next = sources(); next[i][1][key] = 'conflicting-private-value';
    assert.throws(() => verifyDatabaseEnvironment(file, next), error => !error.message.includes(file.DB_PASSWORD) && !error.message.includes('conflicting-private-value'));
    cases++;
  }
  const absent = { ...file }; delete absent[key];
  assert.throws(() => verifyDatabaseEnvironment(absent, sources())); cases++;
}
for (const key of ['DB_URL', 'DB_SSL', 'DB_CONNECTION_STRING', 'DATABASE_URL', 'DATABASE_CONNECTION_STRING', 'PGHOST', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGSSLMODE', 'PGOPTIONS', 'PGSERVICE', 'PGPASSFILE', 'PGAPPNAME', 'PGCONNECT_TIMEOUT']) {
  for (const source of ['file', 'running', 'cache', 'configuration', 'shell']) {
    const next = sources(), altered = { ...file };
    if (source === 'file') altered[key] = '';
    else if (source === 'shell') next.push(['operator shell', { [key]: '' }]);
    else next[['running', 'cache', 'configuration'].indexOf(source)][1][key] = '';
    assert.throws(() => verifyDatabaseEnvironment(altered, next)); cases++;
  }
}
// Matching privileged credentials must never become acceptable for a restricted-role cutover.
const restricted = { ...file, DB_USER: 'flowtrium_app', DB_PASSWORD: 'different-phase-b-value' };
assert.throws(() => verifyDatabaseEnvironment(restricted, sources())); cases++;
const output = process.env.RUNTIME_RESULTS;
assert.ok(output);
fs.writeFileSync(path.join(output, 'environment-gates.json'), JSON.stringify({ success: true, cases }) + '\n');
console.log('Preparation database environment gates: ' + cases + ' passed; values suppressed.');
