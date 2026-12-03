'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const directory = process.env.RUNTIME_RESULTS;
let failed = false;
for (const [name, expected, skipped, suites] of [
  ['unit-contract', 738, 653, 34], ['lineage', 186, 0, 1], ['startup-and-role', 138, 0, 1],
  ['modules-restricted', 14, 0, 1], ['live-screens-restricted', 60, 0, 1],
  ['design-workflow', 248, 0, 1], ['design-workflow-restricted', 248, 0, 1], ['google', 237, 0, 3],
]) {
  try {
    const result = JSON.parse(fs.readFileSync(path.join(directory, name + '.json'), 'utf8'));
    console.log(name + ': ' + result.numPassedTests + '/' + result.numTotalTests + ' passed, ' + result.numFailedTests + ' failed, ' + result.numPendingTests + ' skipped');
    assert.equal(result.success, true);
    assert.equal(result.numPassedTests, expected);
    assert.equal(result.numTotalTests, expected + skipped);
    assert.equal(result.numFailedTests, 0);
    assert.equal(result.numPendingTests, skipped);
    assert.equal(result.numPassedTestSuites, suites);
    assert.equal(result.numFailedTestSuites, 0);
    assert.equal(result.numRuntimeErrorTestSuites || 0, 0);
    if (!skipped) {
      assert.equal(result.numPendingTestSuites, 0);
      assert.equal(result.numTotalTestSuites, suites);
    }
  } catch (error) { failed = true; console.error('FAIL ' + name + ': missing, failed, skipped or unexpected results. ' + error.message); }
}
for (const name of ['environment-gates', 'operational-readiness']) {
  try {
    const result = JSON.parse(fs.readFileSync(path.join(directory, name + '.json'), 'utf8'));
    assert.equal(result.success, true);
    if (name === 'operational-readiness') {
      assert.equal(result.node, 'v22.23.2'); assert.equal(result.postgres, '18.6');
      assert.equal(result.productionStarts, 2); assert.equal(result.schemaUnchanged, true);
    }
    console.log(name + ': PASS');
  } catch { failed = true; console.error('FAIL ' + name + ': missing or unsuccessful results.'); }
}
if (failed) process.exitCode = 1;
else console.log('Compatibility: 894/894, zero failed/skipped; Google: 237/237, zero failed/skipped.');
