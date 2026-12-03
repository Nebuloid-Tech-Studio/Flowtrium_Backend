'use strict';
// Evidence composition is explicit: never rewrite failed Jest JSON or label reused tests as a new execution.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const manifest = require('./prior-evidence.json');
const directory = process.env.RUNTIME_RESULTS;
const read = name => JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8'));
const targets = new Set(['google-chat.test.ts', 'google-calendar.test.ts']);
const nameOf = suite => path.posix.basename(suite.name.replaceAll('\\', '/'));
const identities = suite => suite.assertionResults.map(test => test.fullName).sort();
function inventory(suites) {
  const result = { total: 0, passed: 0, failed: 0, skipped: 0, suitesPassed: 0, suitesFailed: 0, suitesSkipped: 0 };
  for (const suite of suites) {
    assert.ok(suite.assertionResults.length > 0, 'Empty suite: ' + nameOf(suite));
    let failed = false, allSkipped = true;
    for (const test of suite.assertionResults) {
      result.total++;
      if (test.status === 'passed') { result.passed++; allSkipped = false; }
      else if (test.status === 'failed') { result.failed++; allSkipped = false; failed = true; }
      else { assert.equal(test.status, 'pending', 'Unexpected test status'); result.skipped++; }
    }
    if (failed) result.suitesFailed++;
    else if (allSkipped) result.suitesSkipped++;
    else result.suitesPassed++;
  }
  return result;
}
function checkCounts(result, expected) {
  const actual = inventory(result.testResults);
  for (const [key, value] of Object.entries(expected)) assert.equal(actual[key], value, key);
  assert.equal(actual.total, result.numTotalTests);
  assert.equal(actual.passed, result.numPassedTests);
  assert.equal(actual.failed, result.numFailedTests);
  assert.equal(actual.skipped, result.numPendingTests);
  assert.equal(result.numRuntimeErrorTestSuites || 0, 0);
  assert.equal(result.wasInterrupted, false);
  return actual;
}
function originalFailures(result) {
  const failures = result.testResults.flatMap(suite => suite.assertionResults.filter(test => test.status === 'failed').map(test => ({ file: nameOf(suite), test })));
  assert.equal(failures.length, 2);
  for (const file of targets) {
    const failure = failures.filter(item => item.file === file);
    assert.equal(failure.length, 1);
    const service = file === 'google-chat.test.ts' ? 'google-chat' : 'google-calendar';
    assert.equal(failure[0].test.fullName, service + '.routes - route structure should export a router');
    assert.ok(failure[0].test.failureMessages.some(message => message.includes('JWT_ACCESS_SECRET must be set in the environment')));
  }
}
try {
  assert.ok(directory);
  const run = read('prior-run.json'), jobs = read('prior-jobs.json');
  assert.equal(run.id, manifest.runId); assert.equal(run.head_sha, manifest.headSha);
  assert.equal(run.run_attempt, 1); assert.equal(run.event, 'push');
  assert.equal(run.status, 'completed'); assert.equal(run.conclusion, 'failure');
  assert.equal(jobs.jobs.length, 1);
  const job = jobs.jobs[0];
  assert.equal(job.name, 'Node 22.23.2, npm 10.9.8, PostgreSQL 18.6');
  for (const name of [
    'Verify approved application and allowed validation-only changes', 'Pin npm and verify exact runtime versions',
    'Install exact locked dependency profile with engine enforcement', 'Typecheck', 'Production build',
    'Canonical lineage (186)', 'Startup and role (138)', 'Restricted-role modules (14)',
    'Restricted-role live screens (60)', 'Design workflow (248)', 'Restricted-role design workflow (248)',
    'Preparation environment failure gates', 'Actual production-mode startup and operational readiness on synthetic legacy schema',
    'Verify approved tracked application remains unchanged',
  ]) assert.equal(job.steps.find(step => step.name === name)?.conclusion, 'success', 'Reusable step: ' + name);
  const prior = {};
  for (const [name, expected] of Object.entries(manifest.files)) {
    const bytes = fs.readFileSync(path.join(directory, 'prior', name));
    assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), expected, 'Evidence hash: ' + name);
    prior[name] = JSON.parse(bytes.toString('utf8'));
  }
  const unit = prior['unit-contract.json'], google = prior['google.json'];
  checkCounts(unit, { total: 1391, passed: 736, failed: 2, skipped: 653, suitesPassed: 32, suitesFailed: 2, suitesSkipped: 7 });
  checkCounts(google, { total: 237, passed: 235, failed: 2, skipped: 0, suitesPassed: 1, suitesFailed: 2, suitesSkipped: 0 });
  originalFailures(unit); originalFailures(google);
  for (const file of targets) {
    const one = unit.testResults.filter(suite => nameOf(suite) === file);
    const two = google.testResults.filter(suite => nameOf(suite) === file);
    assert.equal(one.length, 1); assert.equal(two.length, 1);
    assert.deepEqual(identities(one[0]), identities(two[0]));
  }
  let compatibility = 0;
  for (const [name, expected] of [['lineage',186],['startup-and-role',138],['modules-restricted',14],['live-screens-restricted',60],['design-workflow',248],['design-workflow-restricted',248]]) {
    const result = prior[name + '.json'];
    assert.equal(result.success, true);
    checkCounts(result, { total: expected, passed: expected, failed: 0, skipped: 0, suitesPassed: 1, suitesFailed: 0, suitesSkipped: 0 });
    compatibility += result.numPassedTests;
    console.log('REUSED run ' + manifest.runId + ': ' + name + ' ' + expected + '/' + expected + ', zero failed/skipped');
  }
  assert.equal(compatibility, 894);
  assert.equal(prior['environment-gates.json'].success, true);
  assert.equal(prior['environment-gates.json'].cases, 98);
  const readiness = prior['operational-readiness.json'];
  assert.equal(readiness.success, true); assert.equal(readiness.productionStarts, 2);
  assert.equal(readiness.schemaUnchanged, true); assert.equal(readiness.node, manifest.node); assert.equal(readiness.postgres, manifest.postgres);
  if (!process.argv.includes('--verify-prior')) {
    assert.equal(process.version, manifest.node);
    const focused = read('focused.json');
    assert.equal(focused.success, true);
    assert.equal(focused.testResults.length, 2);
    assert.deepEqual(focused.testResults.map(nameOf).sort(), [...targets].sort());
    const focusedCounts = checkCounts(focused, { total: 118, passed: 118, failed: 0, skipped: 0, suitesPassed: 2, suitesFailed: 0, suitesSkipped: 0 });
    for (const suite of focused.testResults) {
      const original = google.testResults.find(item => nameOf(item) === nameOf(suite));
      assert.deepEqual(identities(suite), identities(original), 'Test identities changed');
    }
    const compose = original => inventory([...original.testResults.filter(suite => !targets.has(nameOf(suite))), ...focused.testResults]);
    const acceptedUnit = compose(unit), acceptedGoogle = compose(google);
    assert.deepEqual(acceptedUnit, { total: 1391, passed: 738, failed: 0, skipped: 653, suitesPassed: 34, suitesFailed: 0, suitesSkipped: 7 });
    assert.deepEqual(acceptedGoogle, { total: 237, passed: 237, failed: 0, skipped: 0, suitesPassed: 3, suitesFailed: 0, suitesSkipped: 0 });
    const acceptance = {
      success: true, method: 'Explicit composition of original unchanged suites and new Chat/Calendar execution; no full-suite rerun',
      originalRun: manifest.runId, originalCommit: manifest.headSha, focusedRun: process.env.GITHUB_RUN_ID,
      focusedCommit: process.env.GITHUB_SHA, applicationCommit: manifest.applicationSha,
      node: process.version, npm: manifest.npm, postgres: manifest.postgres,
      executedNow: focusedCounts, combinedUnitContract: acceptedUnit, combinedGoogle: acceptedGoogle,
      compatibility: { passed: compatibility, failed: 0, skipped: 0, reusedFromRun: manifest.runId },
      typecheckBuildStartupAndEnvironmentGates: { reusedFromRun: manifest.runId },
    };
    fs.writeFileSync(path.join(directory, 'combined-acceptance.json'), JSON.stringify(acceptance, null, 2) + '\n');
    const summary = 'Executed now: Chat/Calendar 118/118, zero failures/skips.\nCombined evidence: Google 237/237 (118 new + 119 prior); unit/contracts 738 passed, 653 original opt-in skips, zero failed.\nReused original Node 22 evidence: compatibility 894/894, typecheck/build, environment checks and production startup/readiness.\n';
    console.log(summary);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  } else console.log('Original evidence, exact failures and reuse provenance verified; no suites executed by this check.');
} catch (error) {
  console.error('Mandatory focused acceptance FAILED: ' + error.message);
  process.exitCode = 1;
}
