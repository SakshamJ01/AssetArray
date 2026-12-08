const assert = require("node:assert/strict");
const fs = require("node:fs");
const { normalizeCommit } = require("../backend/releaseMetadata");

const checks = [
  ["typecheck", "TypeScript typecheck"],
  ["staging_build", "Web bundle built with isolated staging endpoints"],
  ["web_build", "Production-mode web bundle built without staging endpoints"],
  ["secret_scan", "Web bundle credential scan"],
  ["android_bundle", "Android JavaScript bundle export"],
  ["unit_tests", "Jest"],
  ["backend_syntax", "Backend syntax check"],
  ["release_smoke", "Release verification, persistence and database recovery on isolated MongoDB"],
];

function writeEvidence([manifestPath, jestPath, outcomesPath, outputPath], env) {
  assert.ok(manifestPath && jestPath && outcomesPath && outputPath,
    "Supply the release manifest, Jest results, workflow step outcomes and output paths.");
  const commit = normalizeCommit(env.GITHUB_SHA);
  assert.ok(commit, "Expected the full checked-out GitHub revision.");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assert.equal(manifest.commit, commit, "The build manifest must identify the revision under test.");
  assert.equal(manifest.dirty, false, "The build must come from a clean checkout.");
  const outcomes = JSON.parse(fs.readFileSync(outcomesPath, "utf8"));
  for (const [id, label] of checks) {
    assert.equal(outcomes[id]?.outcome, "success", `Missing successful workflow result for ${label}.`);
  }

  const jest = JSON.parse(fs.readFileSync(jestPath, "utf8"));
  const { numPassedTests, numFailedTests, numPendingTests, numTodoTests, numTotalTests, numPassedTestSuites } = jest;
  assert.equal(jest.success, true, "Jest must report success.");
  assert.equal(numFailedTests, 0);
  assert.ok(Number.isSafeInteger(numPassedTests) && numPassedTests > 0 && Number.isSafeInteger(numPassedTestSuites) && numPassedTestSuites > 0);
  assert.equal(numTotalTests, numPassedTests + numPendingTests + numTodoTests);

  const evidence = {
    evidenceVersion: 1,
    commit,
    appVersion: manifest.version,
    environment: "isolated-ci",
    fixtureData: "synthetic",
    source: {
      repository: env.GITHUB_REPOSITORY,
      event: env.GITHUB_EVENT_NAME,
      runId: env.GITHUB_RUN_ID,
      runAttempt: env.GITHUB_RUN_ATTEMPT,
    },
    completedChecks: checks.map(([, label]) => label),
    jest: { passed: numPassedTests, skipped: numPendingTests, todo: numTodoTests, total: numTotalTests, passingSuites: numPassedTestSuites },
    releaseManifest: {
      entryHtmlSha256: manifest.web.entryHtmlSha256,
      entryScripts: manifest.web.entryScripts,
      schemas: manifest.schemas,
      features: manifest.features,
    },
  };
  fs.writeFileSync(outputPath, JSON.stringify(evidence, null, 2) + "\n");
}

if (require.main === module) writeEvidence(process.argv.slice(2), process.env);
